// lib/ingest/index.ts
// Central job ingestion with deduplication and source priority
//
// This is the single entry point for ingesting jobs from ANY source (ATS or board).
// It handles:
// 1. Company resolution (find or create)
// 2. Dedupe key generation
// 3. Source priority comparison
// 4. Create / update / skip decisions
//
// Usage:
//   import { ingestJob } from '@/lib/ingest'
//   const result = await ingestJob(scrapedJobInput)

import { prisma } from '../prisma'
import { isAdminExpired } from '../admin/adminExpired'
import { enrichAtIngest } from './enrichAtIngest'
import { fixMojibake } from '../jobs/mojibake'
import { upsertCompanyFromBoard } from '../companies/upsertFromBoard'
import { relinkToRepairedCompany } from '../companies/repairCompanyName'
import { cleanApplyUrlForSource, isJobBoardApplyUrl } from '../jobs/applyUrl'
import {
  normalizeSalary,
  parseSalaryFromText,
  extractCompensationSnippet,
  validateHighSalaryEligibility,
  estimateUsdAnnualFromNormalized,
  inferCurrencyFromCountryCode,
  type SalarySource,
} from '../normalizers/salary'
import { atsPostingId } from '../jobs/crossSourceDuplicates'
import { namesOnlyUsStates, normalizeLocation as normalizeLocationData } from '../normalizers/location'
import { countryCodeFromContext } from '../location/subdivisionCountry'
import { countryFromCity, countryFromText, remoteWithoutSinglePlace } from '../location/jobLocation'
import { normalizeCountryCode } from '../location/country'
import { normalizeRole } from '../normalizers/role'
import slugify from 'slugify'
import { parseGreenhouseSalary } from './greenhouseSalaryParser'
import { shouldPreferParsedGreenhouseSalary } from './greenhouseSalaryReconciliation'
import { getShortStableIdForJobId } from '../jobs/jobSlug'
import { buildJobValidThroughDate } from '../jobs/validThrough'
import {
  getMinimumSalaryRejection,
  warnMinimumSalaryRejected,
} from '../jobs/salaryPublicationGate'
import { recordPayObservation } from '../salary/payObservations'
import { notifyJobInsertedForIndexing } from '../jobs/indexingNotifications'
import { enqueueJobIndexingUpdate } from '../jobs/indexingQueue'
import {
  hasJobDescriptionNoise,
  isFullerDescription,
  sanitizeJobDescriptionFields,
} from '../jobs/descriptionCleaning'

import { getSourcePriority, isAtsSource, isBoardSource } from './sourcePriority'
import { makeJobDedupeKey, normalizeUrl } from './dedupeHelpers'
import type {
  ScrapedJobInput,
  IngestResult,
  IngestStats,
  ResolvedCompany,
  IngestExistingJob,
  IngestExistingJobCache,
} from './types'
import { isValidScrapedJob, getValidationErrors } from './types'

function safeUrlsMatch(urlA: string | null | undefined, urlB: string | null | undefined): boolean {
  if (!urlA || !urlB) return false
  if (urlA === urlB) return true

  const normA = normalizeUrl(urlA)
  const normB = normalizeUrl(urlB)
  if (!normA || !normB || normA !== normB) return false

  try {
    const a = new URL(urlA)
    const b = new URL(urlB)

    const aPath = a.pathname.replace(/\/$/, '')
    const pathSegments = aPath.split('/').filter(Boolean)
    const pathLooksSpecific = /\d/.test(aPath) || pathSegments.length >= 3

    // If the path is too generic, avoid treating different query strings as the same job.
    if (!pathLooksSpecific && a.search !== b.search) return false
  } catch {
    // If parsing fails, fall back to normalized comparison.
  }

  return true
}

// =============================================================================
// Configuration
// =============================================================================

/** How many days back to consider a company's ATS scrape as "recent" */
const ATS_RECENT_DAYS = 7

const shouldLogIngest = process.env.NODE_ENV !== 'production' || process.env.DEBUG_INGEST === '1'
const ingestLog = (...args: Parameters<typeof console.log>) => {
  if (shouldLogIngest) console.log(...args)
}

function isIngestDryRun(): boolean {
  return process.env.SCRAPE_DRY_RUN === '1' || process.env.DRY_RUN === '1'
}

function coerceSourceDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}

function getSourceExpirationDate(input: ScrapedJobInput, now = new Date()): Date | null {
  const explicit = coerceSourceDate(input.validThrough) ?? coerceSourceDate(input.expiresAt)
  if (!explicit || explicit.getTime() <= now.getTime()) return null
  return explicit
}

function buildEffectiveValidThroughDate(
  input: ScrapedJobInput,
  fallbackPostedAt?: Date | string | null,
): Date {
  return (
    getSourceExpirationDate(input) ??
    buildJobValidThroughDate(input.postedAt ?? fallbackPostedAt ?? new Date())
  )
}

function getSalaryGateRejection(
  salaryData: ReturnType<typeof processSalary>,
  input: ScrapedJobInput,
): string | null {
  const gateInput = {
    salaryMin: salaryData.salaryMin,
    salaryMax: salaryData.salaryMax,
    salaryCurrency: salaryData.salaryCurrency,
    title: input.title,
    source: input.source,
  }
  const reason = getMinimumSalaryRejection(gateInput)
  if (reason) warnMinimumSalaryRejected(gateInput, reason)
  return reason
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

async function retryPrismaWrite<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastErr: any
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn()
    } catch (err: any) {
      lastErr = err
      const code = err?.code

      // Prisma recommends retrying on transaction conflicts/deadlocks.
      // Also retry transient connection pool issues.
      const retryable =
        code === 'P2034' || // transaction write conflict / deadlock
        code === 'P2024' || // connection pool timeout
        code === 'P1001' || // can't reach database
        code === 'P1002' // database timeout

      if (!retryable || attempt === 3) throw err

      const backoffMs = 100 * 2 ** (attempt - 1)
      ingestLog(`[ingest] retrying ${label} (attempt ${attempt + 1}/3) after ${backoffMs}ms`, code)
      await sleep(backoffMs)
    }
  }

  throw lastErr
}

// =============================================================================
// Main Ingest Function
// =============================================================================

/**
 * Ingest a scraped job into the database.
 * This function handles:
 * - Company resolution (find existing or create new)
 * - Dedupe key generation
 * - Finding existing jobs with same dedupe key or URL
 * - Source priority comparison
 * - Creating new jobs or updating/upgrading existing ones
 */
export async function ingestJob(input: ScrapedJobInput): Promise<IngestResult> {
  // 1. Validate input
  if (!isValidScrapedJob(input)) {
    const errors = getValidationErrors(input)
    console.warn(
      `[ingest] Invalid job input: ${errors.join(', ')}`,
      (input as any).title ?? 'unknown',
    )
    return { status: 'skipped', reason: `validation-failed: ${errors.join(', ')}` }
  }

  const sanitizedDescription = sanitizeJobDescriptionFields(
    input.descriptionHtml,
    input.descriptionText,
  )
  // Text whose UTF-8 was read as Windows-1252 upstream ("â€”" for an em dash) is repaired before anything is stored or parsed.
  input.title = fixMojibake(input.title)
  input.descriptionHtml = sanitizedDescription.descriptionHtml ? fixMojibake(sanitizedDescription.descriptionHtml) : sanitizedDescription.descriptionHtml
  input.descriptionText = sanitizedDescription.descriptionText ? fixMojibake(sanitizedDescription.descriptionText) : sanitizedDescription.descriptionText

  if (sanitizedDescription.polluted) {
    ingestLog(
      `[ingest] skipping polluted description source=${input.source} title="${input.title}" noise=${sanitizedDescription.noiseMatches.join(',')}`,
    )
    return {
      status: 'skipped',
      reason: `polluted-description:${sanitizedDescription.noiseMatches.join(',') || 'unknown'}`,
    }
  }

  try {
    // 2. Resolve company
    const company = await resolveCompany(input)
    if (!company) {
      return { status: 'skipped', reason: 'no-company-resolved' }
    }

    // 3. Generate dedupe key
    const dedupeKey = makeJobDedupeKey(company.id, input.title, input.locationText)
    const incomingPriority = getSourcePriority(input.source)

    const stableJobId = buildJobId(input.source, input.externalId)
    const existing = await findExistingJob(input, company, dedupeKey, stableJobId)
    rememberExistingJob(input.existingJobCache, existing)

    // A job with no apply link we can show is not listed (owner's decision, 2026-12-04): its page said "This listing has
    // no application link right now". 2,198 of the 2,205 such live jobs had only an aggregator link (dice.com 1,744,
    // wellfound.com, himalayas.app, builtin.com …), which cleanApplyUrlForSource drops. Neither created nor refreshed, so
    // a refresh cannot bring back one the self-heal expired; a stored employer link still counts.
    if (!cleanApplyUrlForSource(input.source, input.applyUrl, input.url) && !(existing && cleanApplyUrlForSource(existing.source, existing.applyUrl))) {
      return { status: 'skipped', reason: 'no-apply-link', jobId: existing?.id, dedupeKey: existing?.dedupeKey ?? undefined }
    }

    // 6. Decision logic
    if (!existing) {
      // No existing job - create new one
      const result = await createNewJob(company, input, dedupeKey, incomingPriority)
      if (result.status === 'created' && result.jobId) {
        rememberExistingJob(input.existingJobCache, {
          id: result.jobId,
          title: input.title,
          company: company.name,
          companyId: company.id,
          companyLogo: input.companyLogoUrl ?? null,
          source: input.source,
          url: input.url ?? null,
          applyUrl: cleanApplyUrlForSource(input.source, input.applyUrl, input.url),
          sourcePriority: incomingPriority,
          dedupeKey,
          isExpired: false,
        })
      }
      return result
    }

    // A job the owner expired by hand stays expired, even when its source still lists it (lib/admin/adminExpired.ts).
    // One found live was reactivated in a race (a sync that read it just before the owner's Expire): expire it again.
    if (await isAdminExpired(existing.id)) {
      if (!existing.isExpired) {
        await prisma.job.update({ where: { id: existing.id }, data: { isExpired: true } })
        noteJobWrite(input.existingJobCache, [existing], null)
      }
      return { status: 'skipped', reason: 'expired-by-admin', jobId: existing.id, dedupeKey: existing.dedupeKey ?? undefined }
    }

    // A duplicate the self-heal expired (scripts/remediate-data-quality.ts keeps one live job per apply link) stays
    // expired: a refresh used to set isExpired back to false, so the same copies came back every sync (377 expired again
    // on 2026-11-30, and the Data Quality Guard failed on one revived between its two steps). Any company's live copy
    // counts, as in the self-heal: freehire files re-posts under made-up companies, and a check within the company let
    // each full sync revive those copies until the self-heal expired them again (62 at the end of the 2026-12-09 03:47
    // sync, 24 live at that morning's quality snapshot). The hash index Job_applyUrl_idx serves the query.
    if (existing.isExpired) {
      const link = (cleanApplyUrlForSource(input.source, input.applyUrl, input.url) ?? existing.applyUrl)?.trim()
      const liveCopy =
        link &&
        (await prisma.job.findFirst({
          where: { isExpired: false, applyUrl: link, id: { not: existing.id } },
          select: { id: true },
        }))
      if (liveCopy) {
        return { status: 'skipped', reason: 'duplicate-apply-url', jobId: existing.id, dedupeKey: existing.dedupeKey ?? undefined }
      }
    }

    const existingPriority = existing.sourcePriority ?? 20

    if (incomingPriority > existingPriority) {
      // Incoming source is better - upgrade the job
      return await upgradeJob(existing, company, input, dedupeKey, incomingPriority)
    }

    if (incomingPriority === existingPriority) {
      // Same priority - refresh/update minor fields
      return await refreshJob(existing, input, company, dedupeKey)
    }

    // Incoming source is lower priority - skip
    // But first, check if this should be marked as unverified board job
    if (isBoardSource(input.source) && isAtsSource(existing.source)) {
      // Board job exists in ATS - this is expected, just skip
      return {
        status: 'skipped',
        reason: 'lower-priority-ats-exists',
        jobId: existing.id,
        dedupeKey,
      }
    }

    return {
      status: 'skipped',
      reason: 'lower-priority',
      jobId: existing.id,
      dedupeKey,
    }
  } catch (error: any) {
    console.error(`[ingest] Error ingesting job "${input.title}":`, error?.message || error)
    return { status: 'error', reason: error?.message || 'unknown-error' }
  }
}

// =============================================================================
// Company Resolution
// =============================================================================

async function resolveCompany(input: ScrapedJobInput): Promise<ResolvedCompany | null> {
  if (input.resolvedCompany) {
    return input.resolvedCompany
  }

  const company = await upsertCompanyFromBoard({
    rawName: input.rawCompanyName,
    source: input.source,
    websiteUrl: input.companyWebsiteUrl ?? null,
    linkedinUrl: input.companyLinkedInUrl ?? null,
    applyUrl: input.applyUrl ?? input.url ?? null,
    explicitAtsProvider: input.explicitAtsProvider ?? null,
    explicitAtsUrl: input.explicitAtsUrl ?? null,
  })

  if (!company) return null

  return {
    id: company.id,
    name: company.name,
    slug: company.slug,
    atsProvider: company.atsProvider ?? null,
    atsUrl: company.atsUrl ?? null,
    lastScrapedAt: company.lastScrapedAt ?? null,
  }
}

// =============================================================================
// Job Creation
// =============================================================================

async function createNewJob(
  company: ResolvedCompany,
  input: ScrapedJobInput,
  dedupeKey: string,
  priority: number,
): Promise<IngestResult> {
  // ✅ Remote defaults: prevent empty location objects + enforce remote tagging
  // MUST be at the very top of the job-mutation path (before parsing/gating)
  if (input.isRemote === true && !input.locationText) input.locationText = 'Remote'
  if (input.isRemote === true && !input.remoteRegion) input.remoteRegion = 'Global'

  // Build job ID
  const jobId = buildJobId(input.source, input.externalId)

  const strictExclusionReason = getStrictExclusionReason(input.title, input.employmentType)
  if (strictExclusionReason) {
    return { status: 'skipped', reason: strictExclusionReason, dedupeKey }
  }

  // Process salary
  const salaryData = processSalary(input)
  const salaryGateRejection = getSalaryGateRejection(salaryData, input)
  if (salaryGateRejection) {
    // Not listed, but its pay is kept for the salary pages' "all posted pay" figures (lib/salary/payObservations.ts).
    if (!isIngestDryRun()) {
      const location = processLocation(input)
      await recordPayObservation({
        rejection: salaryGateRejection,
        source: input.source,
        externalId: input.externalId,
        companyId: company.id,
        title: input.title,
        roleSlug: normalizeRole(input.title).roleSlug || null,
        countryCode: location.countryCode ?? null,
        citySlug: location.citySlug ?? null,
        currency: salaryData.currency ?? salaryData.salaryCurrency,
        interval: salaryData.salaryInterval,
        minAnnual: salaryData.minAnnual,
        maxAnnual: salaryData.maxAnnual,
        experienceLevel: inferExperienceLevelFromTitle(input.title),
      })
    }
    return { status: 'skipped', reason: salaryGateRejection, dedupeKey }
  }
  if (salaryData.salaryValidated !== true) {
    return { status: 'skipped', reason: 'salary-not-eligible', dedupeKey }
  }

  // Process location (FIXED: hybrid/onsite must win over isRemote)
  const locationData = processLocation(input)

  // Infer role
  const roleData = normalizeRole(input.title)

  // Check if this is an unverified board job
  const isUnverifiedBoardJob = await checkUnverifiedBoardJob(company, input, dedupeKey)
  const sourceExpiresAt = getSourceExpirationDate(input)
  const validThrough = sourceExpiresAt ?? buildEffectiveValidThroughDate(input)

  // Free, deterministic enrichment: every scraped job is saved already enriched (see ./enrichAtIngest).
  const enrichment = enrichAtIngest({
    title: input.title,
    descriptionHtml: input.descriptionHtml,
    sourceHasSkills: Boolean(input.skills?.length),
    remoteMode: locationData.remoteMode,
    isRemote: locationData.isRemote ?? input.isRemote,
  })

  const jobData = {
    id: jobId,
    shortId: getShortStableIdForJobId(jobId),
    title: input.title,
    company: company.name,
    companyId: company.id,
    companyLogo: input.companyLogoUrl ?? null,
    source: input.source,

    // Dedupe fields
    dedupeKey,
    sourcePriority: priority,
    isUnverifiedBoardJob,

    // Location
    locationRaw: input.locationText ?? null,
    city: locationData.city ?? null,
    citySlug: locationData.citySlug ?? null,
    countryCode: locationData.countryCode ?? null,
    remote: locationData.isRemote ?? input.isRemote ?? false,
    remoteRegion: input.remoteRegion ?? null,
    remoteMode: locationData.remoteMode ?? enrichment.remoteMode ?? null,

    // Salary
    salaryRaw: input.salaryRaw ?? null,
    salaryMin: salaryData.salaryMin,
    salaryMax: salaryData.salaryMax,
    salaryCurrency: salaryData.salaryCurrency,
    salaryPeriod: salaryData.salaryInterval,
    minAnnual: salaryData.minAnnual,
    maxAnnual: salaryData.maxAnnual,
    currency: salaryData.currency,
    isHighSalary: salaryData.isHighSalary,
    // v2.9 hard gate: flags cannot qualify jobs (numeric + validated only)
    isHundredKLocal: false,

    // Salary quality (v2.9)
    salaryValidated: salaryData.salaryValidated,
    salaryConfidence: salaryData.salaryConfidence,
    salarySource: salaryData.salarySource,
    salaryParseReason: salaryData.salaryParseReason,
    salaryNormalizedAt: salaryData.salaryNormalizedAt,
    salaryRejectedAt: salaryData.salaryRejectedAt,
    salaryRejectedReason: salaryData.salaryRejectedReason,
    needsReview: salaryData.needsReview,

    // Job details
    type: input.employmentType ?? 'Full-time',
    employmentType: input.employmentType ?? null,
    experienceLevel: inferExperienceLevelFromTitle(input.title),
    applyUrl: cleanApplyUrlForSource(input.source, input.applyUrl, input.url),
    url: input.url ?? null,
    descriptionHtml: input.descriptionHtml ?? null,
    skillsJson: input.skills?.length ? JSON.stringify(input.skills) : enrichment.skillsJson ?? null,
    benefitsJson: input.benefits?.length ? JSON.stringify(input.benefits) : null,
    requirementsJson: input.requirements?.length ? JSON.stringify(input.requirements) : null,
    techStack: enrichment.techStack ?? null,
    sourceRef: input.sourceRef ?? null,
    visaSponsorship: input.visaSponsorship === true,
    offersEquity: input.offersEquity === true,
    viaRecruiter: input.viaRecruiter === true,
    requiresClearance: input.requiresClearance === true,

    // v2.7+: never write NULL roleSlug (breaks routing/sitemaps); fallback to "other"
    roleSlug: roleData.roleSlug || 'other',

    // Tracking
    externalId: input.externalId,
    isExpired: false,
    lastSeenAt: new Date(),
    postedAt: input.postedAt ?? null,
    expiresAt: sourceExpiresAt,
    validThrough,
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  if (isIngestDryRun()) {
    ingestLog(`[ingest:dry-run] would create job ${jobId}`)
    return { status: 'skipped', reason: 'dry-run-create', jobId, dedupeKey }
  }

  try {
    // Use an atomic upsert to avoid race-condition PK collisions when multiple
    // concurrent ingests attempt to create the same deterministic job id.
    await retryPrismaWrite('job.upsert', async () =>
      prisma.job.upsert({
        where: { id: jobId },
        create: jobData,
        update: {
          lastSeenAt: new Date(),
          updatedAt: new Date(),
          expiresAt: sourceExpiresAt,
          validThrough,
        },
      }),
    )
    noteJobWrite(input.existingJobCache, [input], jobData.applyUrl)

    await notifyJobInsertedForIndexing({
      id: jobId,
      title: input.title,
      externalId: input.externalId,
      source: input.source,
    })

    return { status: 'created', jobId, dedupeKey }
  } catch (error: any) {
    if (error?.code === 'P2002') {
      const target = error?.meta?.target
      const targets = Array.isArray(target)
        ? target
        : typeof target === 'string'
          ? [target]
          : []
      if (targets.some((t) => String(t).toLowerCase().includes('shortid'))) {
        console.error(`[ingest] shortId collision on create: ${jobId}`)
        throw error
      }
      // Other unique constraint collisions should remain visible.
    }
    throw error
  }
}

function hasCriticalFieldsChanged(existing: any, updated: any): boolean {
  if (updated.title !== undefined && updated.title !== existing.title) return true
  if (updated.company !== undefined && updated.company !== existing.company) return true
  if (updated.companyId !== undefined && updated.companyId !== existing.companyId) return true
  if (updated.locationRaw !== undefined && updated.locationRaw !== existing.locationRaw) return true
  if (updated.city !== undefined && updated.city !== existing.city) return true
  if (updated.countryCode !== undefined && updated.countryCode !== existing.countryCode) return true
  if (updated.remote !== undefined && updated.remote !== existing.remote) return true
  if (updated.salaryMin !== undefined && updated.salaryMin !== existing.salaryMin) return true
  if (updated.salaryMax !== undefined && updated.salaryMax !== existing.salaryMax) return true
  if (updated.descriptionHtml !== undefined && updated.descriptionHtml !== existing.descriptionHtml) return true
  return false
}

// =============================================================================
// Job Upgrade (better source found)
// =============================================================================

async function upgradeJob(
  existing: any,
  company: ResolvedCompany,
  input: ScrapedJobInput,
  dedupeKey: string,
  priority: number,
): Promise<IngestResult> {
  // ✅ Remote defaults: prevent empty location objects + enforce remote tagging
  // MUST be at the very top of the job-mutation path (before parsing/gating)
  if (input.isRemote === true && !input.locationText) input.locationText = 'Remote'
  if (input.isRemote === true && !input.remoteRegion) input.remoteRegion = 'Global'

  // ✅ IMPORTANT: prevent “contract/part-time” leakage when incoming payload omits employmentType
  const effectiveEmploymentType =
    input.employmentType ?? existing.employmentType ?? existing.type

  const strictExclusionReason = getStrictExclusionReason(input.title, effectiveEmploymentType)
  if (strictExclusionReason) {
    return { status: 'skipped', reason: strictExclusionReason, jobId: existing.id, dedupeKey }
  }

  // Process salary
  const salaryData = processSalary(input)
  const salaryGateRejection = getSalaryGateRejection(salaryData, input)
  if (salaryGateRejection) {
    return { status: 'skipped', reason: salaryGateRejection, jobId: existing.id, dedupeKey }
  }
  if (salaryData.salaryValidated !== true) {
    return { status: 'skipped', reason: 'salary-not-eligible', jobId: existing.id, dedupeKey }
  }

  // Process location (FIXED: hybrid/onsite must win over isRemote)
  const locationData = processLocation(input)

  // Infer role
  const roleData = normalizeRole(input.title)
  const sourceExpiresAt = getSourceExpirationDate(input)
  const validThrough = sourceExpiresAt ?? buildEffectiveValidThroughDate(input, existing.postedAt)

  const updateData = {
    // Update source info
    source: input.source,
    sourcePriority: priority,
    dedupeKey: await dedupeKeyToStore(existing, company, dedupeKey),
    externalId: input.externalId,
    isUnverifiedBoardJob: false, // Upgraded jobs are verified

    // Update title
    title: input.title,
    shortId: getShortStableIdForJobId(existing.id),
    company: company.name,
    companyId: company.id,
    companyLogo: input.companyLogoUrl ?? existing.companyLogo,

    // Location - prefer new data
    locationRaw: input.locationText ?? existing.locationRaw,
    city: locationData.city ?? existing.city,
    citySlug: locationData.citySlug ?? existing.citySlug,
    countryCode: locationData.countryCode ?? existing.countryCode,
    remote: locationData.isRemote ?? input.isRemote ?? existing.remote,
    remoteRegion: input.remoteRegion ?? existing.remoteRegion,
    remoteMode: locationData.remoteMode ?? existing.remoteMode,

    // Salary - prefer new data if available
    salaryRaw: input.salaryRaw ?? existing.salaryRaw,
    salaryMin: salaryData.salaryMin ?? existing.salaryMin,
    salaryMax: salaryData.salaryMax ?? existing.salaryMax,
    salaryCurrency: salaryData.salaryCurrency ?? existing.salaryCurrency,
    salaryPeriod: salaryData.salaryInterval ?? existing.salaryPeriod,
    minAnnual: salaryData.minAnnual ?? existing.minAnnual,
    maxAnnual: salaryData.maxAnnual ?? existing.maxAnnual,
    currency: salaryData.currency ?? existing.currency,
    isHighSalary: salaryData.isHighSalary ?? existing.isHighSalary,
    isHundredKLocal: false,

    // Salary quality (v2.9)
    salaryValidated: salaryData.salaryValidated,
    salaryConfidence: salaryData.salaryConfidence,
    salarySource: salaryData.salarySource,
    salaryParseReason: salaryData.salaryParseReason,
    salaryNormalizedAt: salaryData.salaryNormalizedAt,
    salaryRejectedAt: salaryData.salaryRejectedAt,
    salaryRejectedReason: salaryData.salaryRejectedReason,
    needsReview: salaryData.needsReview,

    skillsJson: input.skills?.length ? JSON.stringify(input.skills) : existing.skillsJson,
    sourceRef: input.sourceRef ?? existing.sourceRef,
    visaSponsorship: input.visaSponsorship === true ? true : existing.visaSponsorship,
    offersEquity: input.offersEquity === true ? true : existing.offersEquity,
    viaRecruiter: input.viaRecruiter === true ? true : existing.viaRecruiter,
    requiresClearance: input.requiresClearance === true ? true : existing.requiresClearance,

    // ✅ Force type fields to update (prevents old “Contract” from lingering)
    type: input.employmentType ?? existing.type,
    employmentType: input.employmentType ?? existing.employmentType,

    // URLs — never let the apply button point at an aggregator we scraped from, and never let a job-board link replace
    // an employer link found earlier (lib/scrapers/freehireDirectLink.ts finds them; one failed lookup must not undo it).
    applyUrl:
      isJobBoardApplyUrl(input.applyUrl ?? input.url) && existing.applyUrl && !isJobBoardApplyUrl(existing.applyUrl)
        ? cleanApplyUrlForSource(input.source, existing.applyUrl, input.applyUrl, input.url)
        : cleanApplyUrlForSource(input.source, input.applyUrl, input.url, existing.applyUrl),
    url: input.url ?? existing.url,
    descriptionHtml: input.descriptionHtml ?? existing.descriptionHtml,

    // Role (never NULL)
    roleSlug: roleData.roleSlug || 'other',

    // Tracking
    isExpired: false,
    lastSeenAt: new Date(),
    postedAt: input.postedAt ?? existing.postedAt,
    expiresAt: sourceExpiresAt ?? existing.expiresAt ?? null,
    validThrough,
    updatedAt: new Date(),

    // v2.9: deterministic experience level from title
    experienceLevel: inferExperienceLevelFromTitle(input.title),
  }

  const changed = hasCriticalFieldsChanged(existing, updateData)

  if (isIngestDryRun()) {
    ingestLog(`[ingest:dry-run] would upgrade job ${existing.id}`)
    return { status: 'skipped', reason: 'dry-run-upgrade', jobId: existing.id, dedupeKey }
  }

  await prisma.job.update({
    where: { id: existing.id },
    data: updateData,
  })
  noteJobWrite(input.existingJobCache, [existing, input], updateData.applyUrl)

  ingestLog(`[ingest] Upgraded job ${existing.id} from ${existing.source} to ${input.source}`)

  if (changed) {
    await enqueueJobIndexingUpdate(existing.id, 'job_updated', updateData.title)
  }

  return { status: 'upgraded', jobId: existing.id, dedupeKey }
}

// =============================================================================
// Job Refresh (same priority, update minor fields)
// =============================================================================

async function refreshJob(
  existing: any,
  input: ScrapedJobInput,
  company: ResolvedCompany,
  dedupeKey: string,
): Promise<IngestResult> {
  const sourceExpiresAt = getSourceExpirationDate(input)
  // A job stored under an ATS identifier as its company moves to the real company once the name is recovered.
  const relink = relinkToRepairedCompany(existing, company, dedupeKey)
  if (relink.dedupeKey) relink.dedupeKey = await dedupeKeyToStore(existing, company, relink.dedupeKey)
  const updateData: any = {
    lastSeenAt: new Date(),
    updatedAt: new Date(),
    isExpired: false,
    shortId: getShortStableIdForJobId(existing.id),
    ...relink,
  }

  // Fill in a missing description, or replace a truncated preview with the full text
  if (
    input.descriptionHtml &&
    (!existing.descriptionHtml ||
      hasJobDescriptionNoise(String(existing.descriptionHtml || '')) ||
      isFullerDescription(existing.descriptionHtml, input.descriptionHtml))
  ) {
    updateData.descriptionHtml = input.descriptionHtml
  }

  // Fill in missing salary
  if (!existing.salaryMin && !existing.salaryMax && (input.salaryMin || input.salaryMax)) {
    const salaryData = processSalary(input)
    const salaryGateRejection = getSalaryGateRejection(salaryData, input)
    if (salaryGateRejection) {
      return { status: 'skipped', reason: salaryGateRejection, jobId: existing.id, dedupeKey: existing.dedupeKey }
    }
    if (salaryData.salaryValidated === true) {
      updateData.salaryMin = salaryData.salaryMin
      updateData.salaryMax = salaryData.salaryMax
      updateData.salaryCurrency = salaryData.salaryCurrency
      updateData.salaryPeriod = salaryData.salaryInterval
      updateData.minAnnual = salaryData.minAnnual
      updateData.maxAnnual = salaryData.maxAnnual
      updateData.isHighSalary = salaryData.isHighSalary
      updateData.isHundredKLocal = false

      updateData.salaryValidated = salaryData.salaryValidated
      updateData.salaryConfidence = salaryData.salaryConfidence
      updateData.salarySource = salaryData.salarySource
      updateData.salaryParseReason = salaryData.salaryParseReason
      updateData.salaryNormalizedAt = salaryData.salaryNormalizedAt
      updateData.salaryRejectedAt = salaryData.salaryRejectedAt
      updateData.salaryRejectedReason = salaryData.salaryRejectedReason
      updateData.needsReview = salaryData.needsReview
    }
  }

  // A source with a structured workplace type is the authority on remote vs hybrid vs on-site, so a job stored as
  // remote from Ashby's `isRemote` flag (true on hybrid jobs too) is corrected the next time it is seen.
  const loc = processLocation(input)
  if (input.workplaceType) {
    updateData.remote = loc.isRemote
    updateData.remoteMode = loc.remoteMode
  }

  // The country is read again from the source each time the job is seen, so one stored by an earlier, wrong reading
  // ("San Francisco, CA" stored as Canada until 2026-11-09) is corrected. An unknown country never clears a stored one.
  if (loc.countryCode && loc.countryCode !== existing.countryCode) {
    updateData.countryCode = loc.countryCode
  }

  // The source is the authority for skills; visa is only ever turned on (never off) so an earlier detection survives.
  if (input.skills?.length) updateData.skillsJson = JSON.stringify(input.skills)
  if (input.sourceRef) updateData.sourceRef = input.sourceRef
  if (input.visaSponsorship === true) updateData.visaSponsorship = true
  if (input.offersEquity === true) updateData.offersEquity = true
  if (input.viaRecruiter === true) updateData.viaRecruiter = true
  if (input.requiresClearance === true) updateData.requiresClearance = true
  // Structured benefits and requirements fill only an empty field: a list a person, the AI writer or an earlier pass
  // stored is never replaced.
  if (!existing.benefitsJson && input.benefits?.length) updateData.benefitsJson = JSON.stringify(input.benefits)
  if (!existing.requirementsJson && input.requirements?.length) updateData.requirementsJson = JSON.stringify(input.requirements)

  // Free, deterministic enrichment for a job stored before it existed (or without a description at the time): fills
  // only what is empty, never overrides a value a source or an earlier pass gave.
  const enrichment = enrichAtIngest({
    title: input.title,
    descriptionHtml: updateData.descriptionHtml ?? existing.descriptionHtml,
    sourceHasSkills: Boolean(input.skills?.length) || Boolean(existing.skillsJson),
    remoteMode: updateData.remoteMode ?? existing.remoteMode,
    isRemote: updateData.remote ?? existing.remote,
  })
  if (!existing.techStack && enrichment.techStack) updateData.techStack = enrichment.techStack
  if (enrichment.skillsJson && !updateData.skillsJson) updateData.skillsJson = enrichment.skillsJson
  if (enrichment.remoteMode) updateData.remoteMode = enrichment.remoteMode

  // Fill in a missing role. New jobs always get one ("other" at worst), but a job stored before that rule kept an empty
  // role on every refresh, so it was in no role filter or page (2026-11-30 quality snapshot, missing_role: 12 Greenhouse
  // jobs). Only an empty role read from the database is filled (undefined means it was not selected): a stored role is
  // never changed here.
  if (existing.roleSlug === null || existing.roleSlug === '') {
    updateData.roleSlug = normalizeRole(input.title).roleSlug || 'other'
  }

  // Fill in a missing posting date (never move one already stored: datePosted is when the employer first posted it)
  if (!existing.postedAt && input.postedAt) {
    updateData.postedAt = input.postedAt
  }

  // Fill in missing logo
  if (!existing.companyLogo && input.companyLogoUrl) {
    updateData.companyLogo = input.companyLogoUrl
  }

  // Update applyUrl if we previously fell back to the board URL (or had none).
  // This lets board scrapers "upgrade" applyUrl once we can resolve an external/mailto destination.
  // A job-board link never replaces an employer link found earlier (lib/scrapers/freehireDirectLink.ts).
  const keepsEmployerLink = isJobBoardApplyUrl(input.applyUrl) && Boolean(existing.applyUrl) && !isJobBoardApplyUrl(existing.applyUrl)
  if (input.applyUrl && input.applyUrl !== existing.applyUrl && !keepsEmployerLink) {
    const existingApply = existing.applyUrl || ''
    const existingUrl = existing.url || ''
    const shouldUpgradeApplyUrl =
      !existingApply ||
      (existingUrl && existingApply === existingUrl) ||
      (() => {
        try {
          const hostA = new URL(existingApply).hostname.replace(/^www\./, '').toLowerCase()
          const hostB = new URL(existingUrl).hostname.replace(/^www\./, '').toLowerCase()
          return hostA === hostB
        } catch {
          return false
        }
      })()

    if (shouldUpgradeApplyUrl) {
      updateData.applyUrl = input.applyUrl
    }
  }

  // Re-sanitize: clear stale aggregator links and unwrap ad-redirect wrappers
  // (e.g. ad.doubleclick.net → the real employer URL) that were set before the
  // apply-URL rules existed and would otherwise persist across refreshes.
  const resolvedApplyUrl = updateData.applyUrl ?? existing.applyUrl ?? null
  // The job's own page is the fallback, as in the self-heal (scripts/remediate-data-quality.ts): a 4dayweek.io job whose
  // link was AIApply's form gets its 4dayweek.io page back instead of no link.
  const sanitizedApplyUrl = cleanApplyUrlForSource(existing.source, resolvedApplyUrl, existing.url)
  // The cleaned value replaces whatever the update held: comparing only with the stored link let an aggregator link
  // through when the stored one had already been cleared to null (self-heal), so every sync wrote it back.
  if (sanitizedApplyUrl !== (existing.applyUrl ?? null)) {
    updateData.applyUrl = sanitizedApplyUrl
  } else {
    delete updateData.applyUrl
  }

  if (sourceExpiresAt) {
    updateData.expiresAt = sourceExpiresAt
  }

  const changed = hasCriticalFieldsChanged(existing, updateData)

  if (isIngestDryRun()) {
    ingestLog(`[ingest:dry-run] would refresh job ${existing.id}`)
    return { status: 'skipped', reason: 'dry-run-refresh', jobId: existing.id, dedupeKey: existing.dedupeKey }
  }

  await prisma.job.update({
    where: { id: existing.id },
    data: {
      ...updateData,
      validThrough: sourceExpiresAt ?? buildEffectiveValidThroughDate(input, existing.postedAt),
    },
  })
  noteJobWrite(input.existingJobCache, [existing, input], updateData.applyUrl ?? existing.applyUrl)

  if (changed) {
    await enqueueJobIndexingUpdate(existing.id, 'job_updated', updateData.title || existing.title)
  }

  return { status: 'updated', jobId: existing.id, dedupeKey: existing.dedupeKey }
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * The key to write on a stored job, or undefined (leave its key alone) when another row already holds it: (companyId,
 * dedupeKey) is unique. A re-posted job is matched to the live copy with its apply link while the old posting's row keeps
 * the title-and-place key, so writing it failed on every sync. The copy is found again by its (source, externalId).
 */
async function dedupeKeyToStore(
  existing: IngestExistingJob,
  company: ResolvedCompany,
  dedupeKey: string,
): Promise<string | undefined> {
  if (existing.companyId === company.id && existing.dedupeKey === dedupeKey) return dedupeKey
  const holder = await prisma.job.findFirst({
    where: { companyId: company.id, dedupeKey, id: { not: existing.id } },
    select: { id: true },
  })
  return holder ? undefined : dedupeKey
}

function existingJobSelect() {
  return {
    id: true,
    externalId: true,
    title: true,
    roleSlug: true,
    company: true,
    companyId: true,
    companyLogo: true,
    source: true,
    url: true,
    applyUrl: true,
    sourcePriority: true,
    dedupeKey: true,
    isExpired: true,
    employmentType: true,
    type: true,
    descriptionHtml: true,
    salaryRaw: true,
    salaryMin: true,
    salaryMax: true,
    salaryCurrency: true,
    salaryPeriod: true,
    minAnnual: true,
    maxAnnual: true,
    currency: true,
    isHighSalary: true,
    salaryValidated: true,
    salaryConfidence: true,
    salarySource: true,
    salaryParseReason: true,
    salaryNormalizedAt: true,
    salaryRejectedAt: true,
    salaryRejectedReason: true,
    needsReview: true,
    locationRaw: true,
    city: true,
    citySlug: true,
    countryCode: true,
    remote: true,
    remoteRegion: true,
    remoteMode: true,
    postedAt: true,
  } as const
}

/**
 * The posting's stored row: the one matching by dedupe key, URL or id (findExistingJobByKeys), unless the database holds
 * another row for the same (source, externalId). That pair is unique, and the stored id is not always built from it (a
 * job first stored by one source and later upgraded keeps its old id), so a posting whose title or place changed would
 * match nothing here, be created again, and fail with "Unique constraint failed on the fields: (`externalId`,`source`)":
 * 805 postings on 2026-11-16. When the match is a copy with another identity, the posting's own row wins: upgrading the
 * copy would give it an identity that row already holds.
 */
async function findExistingJob(
  input: ScrapedJobInput,
  company: ResolvedCompany,
  dedupeKey: string,
  stableJobId: string,
): Promise<IngestExistingJob | null> {
  const found = await findExistingJobByKeys(input, company, dedupeKey, stableJobId)
  const sameIdentity =
    found !== null &&
    found.source === input.source &&
    (found.externalId !== undefined ? found.externalId === input.externalId : found.id === stableJobId)
  if (sameIdentity) return found

  // The ATS sync reads every posting's own row in one query per company (lib/jobs/ingestFromAts.ts), so most postings
  // need no query here: about 49,000 of the 87,000 postings in the 2026-12-03 scrape were new and turned away by the pay
  // floor, and each cost this lookup and the apply-link one below, from GitHub's runner to the database in Europe.
  const cache = input.existingJobCache
  const identity = ingestIdentityKey(input.source, input.externalId)
  const own = cache?.identities?.has(identity)
    ? (cache.identities.get(identity) ?? null)
    : await prisma.job.findUnique({
        where: { externalId_source: { externalId: input.externalId, source: input.source } },
        select: existingJobSelect(),
      })
  if (own) return own
  // A match by dedupe key, title or URL that is not the posting's own row: often the same employer's earlier posting of
  // the job, re-posted under a new id. When a live job already has the incoming link, that job is this posting's copy:
  // Formlabs' re-posted "Manager, Paid Media" was matched to the old posting's row by its title, before any link lookup,
  // and the new link written onto it, next to freehire's copy of the new posting (duplicate_apply_url, 2026-12-10
  // database audit: Formlabs, Tyson & Mendes, Olsson).
  if (found) return (await findLiveCopyByLink(input, company, cache)) ?? found
  return findLiveCopyByLink(input, company, cache)
}

/** A live job with the posting's apply link: the company's own, another company's, or the employer's ATS copy. */
async function findLiveCopyByLink(
  input: ScrapedJobInput,
  company: ResolvedCompany,
  cache: ScrapedJobInput['existingJobCache'],
): Promise<IngestExistingJob | null> {
  // The same posting from another source (the employer's ATS and freehire, each with its own id, often another title or
  // place) matched nothing above and was created as a second live row, which the self-heal then expired: 17 per full
  // sync, 33 live at the 2026-12-01 quality snapshot (duplicate_apply_url). A live job of the company with the same apply
  // link is the stored copy, as the self-heal already counts it (one live job per link); source priority then decides.
  const link = cleanApplyUrlForSource(input.source, input.applyUrl, input.url)?.trim()
  if (!link) return null
  // The cache holds every link of the company's rows (and each one written since), so a link it lacks cannot match.
  const sameLink =
    cache?.applyUrls && !cache.applyUrls.has(link)
      ? null
      : await prisma.job.findFirst({
          where: { companyId: company.id, isExpired: false, applyUrl: link },
          select: existingJobSelect(),
        })
  if (sameLink) return sameLink

  // Another company's live row with the same link. freehire files re-posts under made-up companies, so the employer's own
  // posting that arrives after freehire's copy, and Jobgether's one-per-city re-posts, matched nothing above and were
  // stored twice until the self-heal expired one (duplicate_apply_url, 9 at the 2026-12-08 snapshot). The hash index
  // Job_applyUrl_idx serves the query; the ATS sync reads these rows for all its postings at once (liveLinkCopies).
  const elsewhere = cache?.liveLinkCopies
    ? (cache.liveLinkCopies.get(link) ?? null)
    : await prisma.job.findFirst({ where: { applyUrl: link, isExpired: false }, select: existingJobSelect() })
  if (elsewhere) return elsewhere

  // freehire stores many re-posts under a made-up company ("event-management", "data-business-intelligence"), so the
  // lookup above misses them (46 live pairs at the 2026-12-03 snapshot). A Greenhouse, Ashby or Lever link names the
  // employer's posting id, which finds the employer's own copy through the (source, externalId) index, whatever company
  // record holds it. Live copies only: an expired one does not keep a live re-post out.
  const atsCopy = employerCopyIdentity(link, input.source)
  if (!atsCopy) return null
  const employer = await prisma.job.findUnique({ where: { externalId_source: atsCopy }, select: existingJobSelect() })
  return employer && !employer.isExpired ? employer : null
}

/** The employer's own (source, externalId) a Greenhouse, Ashby or Lever link names, unless it is the incoming source. */
function employerCopyIdentity(link: string, incomingSource: string): { source: string; externalId: string } | null {
  const id = atsPostingId(link)
  let identity: { source: string; externalId: string } | null = null
  if (id?.startsWith('greenhouse:')) identity = { source: 'ats:greenhouse', externalId: id.slice('greenhouse:'.length) }
  else if (id?.startsWith('uuid:')) {
    const source = /lever\.co\//i.test(link) ? 'ats:lever' : /ashby/i.test(link) ? 'ats:ashby' : null
    if (source) identity = { source, externalId: id.slice('uuid:'.length) }
  }
  return identity && identity.source !== incomingSource ? identity : null
}

async function findExistingJobByKeys(
  input: ScrapedJobInput,
  company: ResolvedCompany,
  dedupeKey: string,
  stableJobId: string,
): Promise<IngestExistingJob | null> {
  const cache = input.existingJobCache
  if (cache) {
    const existingByKey = cache.byDedupeKey.get(dedupeKey)
    if (existingByKey) return existingByKey

    const titleSourceCandidates = [
      ...(cache.byTitleCompanySource.get(
        titleCompanySourceKey(company.name, input.source, input.title),
      ) ?? []),
      ...(cache.byTitleCompanySource.get(titleCompanySourceKey(null, input.source, input.title)) ??
        []),
    ]
    const existingByUrl = findUrlMatch(titleSourceCandidates, input)
    if (existingByUrl) return existingByUrl

    return cache.byId.get(stableJobId) ?? null
  }

  // Look for existing job by dedupe key, including expired rows so a live
  // ATS posting can reactivate a previously expired record.
  const existingByKey = await prisma.job.findFirst({
    where: {
      companyId: company.id,
      dedupeKey,
    },
    select: existingJobSelect(),
  })

  // URL fallback guards against duplicate rows caused by title/location/key drift.
  const existingByUrl =
    input.url || input.applyUrl
      ? findUrlMatch(
          await prisma.job.findMany({
            where: {
              companyId: company.id,
              source: input.source,
              title: { equals: input.title, mode: 'insensitive' },
              isExpired: false,
            },
            select: existingJobSelect(),
          }),
          input,
        )
      : null

  // Company-name fallback covers older rows where company resolution changed across runs.
  const existingByTitleCompanySource =
    !existingByKey && !existingByUrl && (input.url || input.applyUrl)
      ? findUrlMatch(
          await prisma.job.findMany({
            where: {
              company: { equals: company.name, mode: 'insensitive' },
              source: input.source,
              title: { equals: input.title, mode: 'insensitive' },
              isExpired: false,
            },
            select: existingJobSelect(),
          }),
          input,
        )
      : null

  // Stable-id fallback prevents create/upsert churn when metadata changes slightly.
  const existingById = await prisma.job.findUnique({
    where: { id: stableJobId },
    select: existingJobSelect(),
  })

  return existingByKey || existingByUrl || existingByTitleCompanySource || existingById
}

function titleCompanySourceKey(
  companyName: string | null | undefined,
  source: string | null | undefined,
  title: string | null | undefined,
): string {
  return [
    String(companyName ?? '').trim().toLowerCase(),
    String(source ?? '').trim().toLowerCase(),
    String(title ?? '').trim().toLowerCase(),
  ].join('::')
}

function findUrlMatch(
  jobs: readonly IngestExistingJob[],
  input: ScrapedJobInput,
): IngestExistingJob | null {
  if (!input.url && !input.applyUrl) return null

  return (
    jobs.find(
      (job) =>
        safeUrlsMatch(job.url, input.url) ||
        safeUrlsMatch(job.applyUrl, input.applyUrl) ||
        safeUrlsMatch(job.url, input.applyUrl) ||
        safeUrlsMatch(job.applyUrl, input.url),
    ) ?? null
  )
}

function rememberExistingJob(
  cache: IngestExistingJobCache | null | undefined,
  job: IngestExistingJob | null | undefined,
) {
  if (!cache || !job) return

  cache.byId.set(job.id, job)

  if (job.dedupeKey) {
    cache.byDedupeKey.set(job.dedupeKey, job)
  }

  if (job.source && job.title) {
    const titleKey = titleCompanySourceKey(job.company, job.source, job.title)
    const jobs = cache.byTitleCompanySource.get(titleKey) ?? []
    const existingIndex = jobs.findIndex((candidate) => candidate.id === job.id)
    if (existingIndex >= 0) {
      jobs[existingIndex] = job
    } else {
      jobs.push(job)
    }
    cache.byTitleCompanySource.set(titleKey, jobs)

    const sameCompanyTitleKey = titleCompanySourceKey(null, job.source, job.title)
    if (sameCompanyTitleKey !== titleKey) {
      const sameCompanyJobs = cache.byTitleCompanySource.get(sameCompanyTitleKey) ?? []
      const sameCompanyIndex = sameCompanyJobs.findIndex((candidate) => candidate.id === job.id)
      if (sameCompanyIndex >= 0) {
        sameCompanyJobs[sameCompanyIndex] = job
      } else {
        sameCompanyJobs.push(job)
      }
      cache.byTitleCompanySource.set(sameCompanyTitleKey, sameCompanyJobs)
    }
  }
}

/** Key of IngestExistingJobCache.identities: a job's (source, externalId), unique in the database. */
export function ingestIdentityKey(source: string, externalId: string): string {
  return `${source}\u0000${externalId}`
}

/**
 * After a write to a job row: the cache no longer answers for the identities involved (an upgrade moves a row to the
 * posting's identity, an admin expiry changes isExpired), so their lookups go back to the database, and the link written
 * joins the company's links.
 */
function noteJobWrite(
  cache: IngestExistingJobCache | null | undefined,
  rows: Array<{ source?: unknown; externalId?: unknown }>,
  applyUrl: string | null | undefined,
) {
  if (!cache) return
  for (const row of rows) {
    if (typeof row.source === 'string' && typeof row.externalId === 'string') cache.identities?.delete(ingestIdentityKey(row.source, row.externalId))
  }
  if (applyUrl) cache.applyUrls?.add(applyUrl)
}

function buildJobId(source: string, externalId: string): string {
  const safeExternalId = externalId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 200)
  return `${source}:${safeExternalId}`
}

function processSalary(input: ScrapedJobInput) {
  let salaryMin = input.salaryMin ?? null
  let salaryMax = input.salaryMax ?? null
  let salaryCurrency = input.salaryCurrency ?? null
  let salaryInterval = input.salaryInterval ?? 'year'
  let salarySource: SalarySource = 'none'
  let currencyAmbiguous = false
  const now = new Date()
  const inferredCountryCode = input.locationText
    ? countryToCode(normalizeLocationData(input.locationText).country)
    : null
  const isBoardSource = String(input.source || '').startsWith('board:')
  const isGreenhouseSource = input.source === 'ats:greenhouse'
  const greenhouseRawMeta = isGreenhouseSource
    ? (input.raw as any)?.metadata ?? (input.raw as any)?.greenhouseMetadata ?? null
    : null
  const greenhouseSalary = isGreenhouseSource
    ? parseGreenhouseSalary({
        html: input.descriptionHtml ?? '',
        locationText: input.locationText ?? null,
        countryCode: inferredCountryCode,
        metadata: greenhouseRawMeta,
      })
    : null

  // Try Greenhouse-specific parsing first, and also repair suspicious structured salary ranges
  // that were ingested with a non-annual interval even though the source HTML is annual.
  if (
    greenhouseSalary &&
    shouldPreferParsedGreenhouseSalary({
      structured: {
        min: salaryMin,
        max: salaryMax,
        currency: salaryCurrency,
        interval: salaryInterval,
      },
      parsed: greenhouseSalary,
    })
  ) {
    salaryMin = greenhouseSalary.min
    salaryMax = greenhouseSalary.max
    salaryCurrency = greenhouseSalary.currency
    salaryInterval = greenhouseSalary.interval ?? 'year'
    salarySource = 'descriptionText'
    currencyAmbiguous = !greenhouseSalary.currency
  }

  // ATS structured salary
  if (
    salarySource === 'none' &&
    (input.salaryMin != null || input.salaryMax != null) &&
    input.salaryCurrency != null
  ) {
    salarySource = isBoardSource ? 'salaryRaw' : 'ats'
    if (String(input.salaryCurrency).trim() === '$') currencyAmbiguous = true
  }

  // Fallback: Try parsing from text if no explicit values
  if (salaryMin === null && salaryMax === null) {
    const salaryRawText: string = input.salaryRaw ?? ''
    const descText: string = input.descriptionText ?? input.descriptionHtml ?? ''
    const descriptionSnippet = salaryRawText ? '' : extractCompensationSnippet(descText) ?? ''
    const textToParse: string = salaryRawText || descriptionSnippet

    if (textToParse.length > 0) {
      const parsed = parseSalaryFromText(textToParse)
      if (parsed) {
        const inferredCurrency =
          parsed.currency == null && /\$/.test(parsed.raw)
            ? inferCurrencyFromCountryCode(inferredCountryCode)
            : null
        salaryMin = parsed.min
        salaryMax = parsed.max
        salaryCurrency = parsed.currency ?? inferredCurrency
        salaryInterval = parsed.interval ?? 'year'
        salarySource = salaryRawText ? 'salaryRaw' : 'descriptionText'
        if (parsed.currency == null && /\$/.test(parsed.raw) && inferredCurrency == null) {
          currencyAmbiguous = true
        }
      }
    }
  }

  const normalized = normalizeSalary({
    min: salaryMin,
    max: salaryMax,
    currency: salaryCurrency,
    interval: salaryInterval,
  })

  const validation = validateHighSalaryEligibility({
    normalized,
    source: salarySource,
    currencyAmbiguous,
    now,
    title: input.title,
  })

  const usdAnnual = estimateUsdAnnualFromNormalized(normalized)
  const needsReview =
    validation.salaryValidated === true &&
    usdAnnual != null &&
    usdAnnual > 600_000 &&
    usdAnnual < 2_000_000

  return {
    salaryMin: salaryMin !== null ? BigInt(Math.round(salaryMin)) : null,
    salaryMax: salaryMax !== null ? BigInt(Math.round(salaryMax)) : null,
    salaryCurrency,
    salaryInterval,
    minAnnual: normalized.minAnnual,
    maxAnnual: normalized.maxAnnual,
    currency: normalized.currency,
    isHighSalary: validation.salaryValidated === true,
    needsReview,
    ...validation,
  }
}

const BANNED_TITLE_RE =
  /\b(junior|jr\.?|entry[- ]level|intern|internship|graduate|new\s*grad|new\s*graduate)\b/i
const BANNED_TYPE_RE = /\b(part[- ]time|contract|temporary)\b/i

function getStrictExclusionReason(
  title: string | null | undefined,
  employmentType: string | null | undefined,
): string | null {
  const t = String(title ?? '')
  if (BANNED_TITLE_RE.test(t)) return 'banned-title'

  const type = String(employmentType ?? '')
  if (BANNED_TYPE_RE.test(type) || BANNED_TYPE_RE.test(t)) return 'banned-employment-type'

  return null
}

function inferExperienceLevelFromTitle(title: string | null | undefined): string | null {
  const t = ` ${String(title ?? '').toLowerCase()} `
  if (/\b(principal)\b/.test(t)) return 'principal'
  if (/\b(staff)\b/.test(t)) return 'staff'
  if (/\b(senior|sr\.?)\b/.test(t)) return 'senior'
  if (/\b(lead)\b/.test(t)) return 'lead'
  if (/\b(director)\b/.test(t)) return 'director'
  if (/\b(vp|vice president)\b/.test(t)) return 'vp'
  if (/\b(chief|cto|ceo|cpo|coo|ciso|cio)\b/.test(t)) return 'c-level'
  return null
}

/**
 * Location normalization (v2.9):
 * - If normalizer says "hybrid" → remote=false, remoteMode='hybrid' (wins)
 * - If normalizer says "onsite" → remote=false, remoteMode='onsite' (wins)
 * - Only then consider true remote via input.isRemote or location.isRemote
 */
export function processLocation(input: ScrapedJobInput) {
  const locationText = input.locationText || ''
  const location = normalizeLocationData(locationText)
  // A location without a country name ("Nürnberg, Bayern", "Kanton Zürich") falls back to its state/canton, or to
  // Switzerland for a Swiss-franc salary. processSalary keeps its own country lookup unchanged.
  const currency = String(input.salaryCurrency ?? '').toUpperCase()
  const normalizedCountry = countryToCode(location.country)
  // A bare trailing "CA" is read as Canada, but with US-dollar pay it is California ("Remote, CA": DeepSeas, hiring
  // "across the U.S.", showed "Remote · Canada"; 2026-11-19 audit).
  const californiaNotCanada = normalizedCountry === 'CA' && currency === 'USD' && /(^|[\s,(/])CA\)?\s*$/.test(locationText.trim())
  const statedCountry =
    (californiaNotCanada ? 'US' : normalizedCountry) ??
    countryCodeFromContext(locationText, input.salaryCurrency) ??
    stateOrCountryCodeByCurrency(location, input.salaryCurrency) ??
    // "Alhambra, CA", "Remote - TX", "Mojave, CA; Long Beach, CA; Remote" or "Texas" with US-dollar pay: the text names
    // only US states. A code alone is never read as a country (CA is also Canada), so the pay settles it, as for
    // "Remote, CA" above (missing_country, 2026-11-30 and 2026-12-07).
    (currency === 'USD' && ((!location.country && location.region?.trim().toUpperCase() === 'CA') || namesOnlyUsStates(locationText))
      ? 'US'
      : null)
  // A country named anywhere in the text: "Remote from Spain", "Remote (USA), strong preference…", "Allentown,
  // Pennsylvania", and dash-separated "United States-Pennsylvania-Philadelphia".
  const textCountry =
    countryFromText(locationText) ?? (locationText.includes('-') ? countryFromText(locationText.replace(/\s*-\s*/g, ', ')) : null)
  // "Remote from Spain" and "Remote (USA)" are not cities.
  const city = location.city && !/\bremote\b/i.test(location.city) ? location.city : null
  // normalizeLocation takes the last segment as the country, so on-site jobs at "Irvine, California", "Hamburg, Hamburg"
  // or "Redwood City" got none. For on-site and hybrid jobs only (remote jobs keep the rule above): the location text read
  // the way job pages read it ("..., NV, United States", US states), else a city we have a page for, else a national pay
  // currency. City and currency must agree when both are known ("Birmingham, Jefferson County" paid in USD is Alabama, not
  // England), and the euro never names a country ("Kerestinec, HR" is in Croatia).
  // "Greater Hamburg Area", "Greater Munich Metropolitan Area" (LinkedIn's names for a city's area) are that city.
  const metroCity = (s: string | null) => s?.replace(/^greater\s+/i, '').replace(/\s+(?:metropolitan\s+|metro\s+)?area$/i, '') ?? null
  // "Dortmund (DE)", "Dublin (NOCC)": a note in brackets after the city (2026-12-28 database audit, missing_country). A
  // two-letter code in the bracket must be the city's own country ("Paris (TX)" is not Paris, France).
  const bracketedCity = (s: string | null): string | null => {
    const m = s?.match(/^(.+?)\s*\(([^()]*)\)\s*$/)
    if (!m) return null
    const cc = countryFromCity(m[1])
    return cc && (!/^[a-z]{2}$/i.test(m[2].trim()) || m[2].trim().toUpperCase() === cc) ? cc : null
  }
  const byCity =
    countryFromCity(location.city) ??
    countryFromCity(location.country) ?? // "Mitte, Berlin": the last segment is a city
    countryFromCity(metroCity(location.city)) ??
    bracketedCity(location.city)
  // The source's own stated country (Workday, Oracle, freehire with one listed country) places "Barmen, Wuppertal",
  // "Rotterdam - Hofplein 19" or a remote "Chicago" that the text alone cannot (quality finding `missing_country`,
  // 2026-11-25). It comes after the text, so a country the text names still wins; and a remote job whose text names no
  // single place ("Remote", "Worldwide", "EMEA") does not take it, since there it is only where the employer files the job.
  const sourceCountry = normalizeCountryCode(input.countryCode)
  const remoteNoPlace = remoteWithoutSinglePlace({ remoteMode: 'remote', locationRaw: locationText })
  const byCurrency = CURRENCY_COUNTRY[currency] ?? null
  // Remote jobs take a country only from the location text (stated or named in it), never from the city or the pay
  // currency: a remote job paid in dollars is not necessarily open only to the US. They used to take only the stated
  // one, so the examples above had no country and were missing from the country and region filters.
  // "Boston, MA / Remote", "Long Beach, CA; Remote", "Boise, ID remote", "San Jose, California or Remote": a place the rules
  // read, with a remote marker after it that kept them from reading it (2026-12-04 database audit, missing_country). The
  // place alone is read with the same rules; a city alone ("Boston - Remote") still gives a remote job no country.
  const placeOnly = stripRemoteSuffix(locationText)
  const placeOnlyCountry = placeOnly && placeOnly !== locationText.trim() ? processLocation({ ...input, locationText: placeOnly }).countryCode : null
  // A remote job paid in dollars whose text names only US cities (and states) is in the US: "Boston or Remote", "Palo
  // Alto", "Remote, New York City, or Oakland" (owner's decision, 2026-12-10; about 35 of 101 missing_country jobs).
  // The same for Canada: a remote job paid in Canadian dollars at Canadian cities ("Montreal", "Remote or Mississauga";
  // owner's decision, 2026-12-10).
  const remoteCityCountry =
    currency === 'USD' && namesOnlyCitiesIn(locationText, 'US') ? 'US' : currency === 'CAD' && namesOnlyCitiesIn(locationText, 'CA') ? 'CA' : null
  // LinkedIn names a metropolitan area after its main city ("Greater Sydney Area", "Greater Vancouver Metropolitan Area"),
  // so the city decides even when the pay is in another country's currency (7 jobs paid in USD, 2026-12-13 audit).
  const linkedInArea = /^greater\s.+\barea$|\smetropolitan\s+area$/i.test(locationText.trim())
  const countryCode = (onsite: boolean): string | null =>
    statedCountry ??
    textCountry ??
    placeOnlyCountry ??
    (!onsite ? remoteCityCountry : null) ??
    (onsite || !remoteNoPlace ? sourceCountry : null) ??
    (onsite ? (byCity && byCurrency && byCity !== byCurrency && !linkedInArea ? null : byCity ?? byCurrency) : null)

  // A structured workplace type from the source decides; otherwise the location text does. Ashby marks hybrid jobs
  // `isRemote: true` (OpenAI on 2026-11-09: 533 of 814), so that flag alone stored hybrid jobs as remote.
  const kind = input.workplaceType ?? location.kind

  // ✅ Hybrid / Onsite must win over any “isRemote” heuristic
  if (kind === 'hybrid') {
    return {
      city,
      citySlug: city ? slugify(city, { lower: true, strict: true }) : null,
      countryCode: countryCode(true),
      isRemote: false,
      remoteMode: 'hybrid',
    }
  }

  if (kind === 'onsite') {
    return {
      city,
      citySlug: city ? slugify(city, { lower: true, strict: true }) : null,
      countryCode: countryCode(true),
      isRemote: false,
      remoteMode: 'onsite',
    }
  }

  // True remote only
  const effectiveRemote = kind === 'remote' || input.isRemote === true || location.isRemote === true

  return {
    city,
    citySlug: city ? slugify(city, { lower: true, strict: true }) : null,
    countryCode: countryCode(!effectiveRemote),
    isRemote: effectiveRemote,
    // No source field and no location wording says how the job is worked: leave it unknown. A city or country alone was
    // stored as on-site, which kept the description reader (enrichAtIngest / remoteEvidence) from ever marking it
    // remote: "Software Architect ... AI-Enabled", location "Germany", showed "Onsite" though its posting is remote
    // (2026-11-19 audit). An unknown job's JobPosting still gets its jobLocation (lib/seo/jobJsonLd.ts).
    remoteMode: effectiveRemote ? 'remote' : null,
  }
}

/** The location text without a trailing remote marker ("/ Remote", "; Remote", " remote", " or Remote", " preferred"). */
/**
 * True when every place in the text is a city of `country` we know (countryFromCity), with remote words dropped:
 * "Boston or Remote", "Remote: New York City", "Montréal - Remote". For the US a state counts as a place too ("Remote -
 * DC; Remote - NJ; Remote - NYC"), and so do "City, X County" and "(Multiple States)". A place we cannot read, or one in
 * another country, makes it false.
 */
export function namesOnlyCitiesIn(raw: string | null | undefined, country: 'US' | 'CA'): boolean {
  // Underscores as separators, "(HQ)", and "NJ Metro" for a state's metro area (missing_country, 2026-12-13):
  // "Los Angeles_California , Minneapolis_MN", "Framingham, Massachusetts (HQ)", "Remote - NJ Metro".
  const text = String(raw ?? '')
    .replace(/_/g, ', ')
    .replace(/\(?\b(?:hq|headquarters)\b\)?/gi, '')
    .replace(/\b([A-Za-z]{2})\s+metro\b/gi, '$1')
  if (country === 'US' && namesOnlyUsStates(text)) return true
  // "Alhambra, Los Angeles County", "(Multiple States)": US forms with no city we know (missing_country, 2026-12-10).
  const bare = text.replace(/\b(?:remote|hybrid)\b/gi, '').replace(/^[\s,;:()-]+|[\s,;:()-]+$/g, '')
  if (country === 'US' && (/^[a-z .'-]+,\s*[a-z .'-]+ county$/i.test(bare) || /^multiple (?:us )?states$/i.test(bare))) return true
  const metro = (s: string) => s.replace(/^greater\s+/i, '').replace(/\s+(?:metropolitan\s+|metro\s+)?area$/i, '')
  const parts = text
    .split(/[;|/,:()]|\s[-–]\s?|[-–]\s|\bor\b|\band\b/i)
    .map((p) => p.replace(/\b(?:remote|hybrid|preferred|based|only)\b/gi, '').replace(/[.\s]+$/g, '').trim())
    .filter(Boolean)
  if (!parts.length) return false
  let city = false
  for (const p of parts) {
    if (countryFromCity(p) === country || countryFromCity(metro(p)) === country) city = true
    else if (country !== 'US' || !namesOnlyUsStates(p)) return false
  }
  return city
}

function stripRemoteSuffix(text: string): string {
  let t = text.trim()
  for (let prev = ''; prev !== t; ) {
    prev = t
    t = t.replace(/\s*(?:[;,/|]|\bor\b)?\s*\b(?:remote|preferred)\b\s*$/i, '').trim()
  }
  return t
}

const CURRENCY_COUNTRY: Record<string, string> = { USD: 'US', CAD: 'CA', GBP: 'GB', AUD: 'AU', CHF: 'CH' }

// The normalizer leaves "Frankfurt, DE" without a country ("DE" is also Delaware); the pay currency settles it.
const STATE_OR_COUNTRY_CODE_CURRENCY: Record<string, string> = { CA: 'CAD', DE: 'EUR', IN: 'INR' }

function stateOrCountryCodeByCurrency(
  location: { region: string | null; country: string | null },
  salaryCurrency: string | null | undefined,
): string | null {
  const code = String(location.region ?? '').trim().toUpperCase()
  const currency = String(salaryCurrency ?? '').trim().toUpperCase()
  return !location.country && currency && STATE_OR_COUNTRY_CODE_CURRENCY[code] === currency ? code : null
}

function countryToCode(country: string | null | undefined): string | null {
  if (!country) return null

  const map: Record<string, string> = {
    'united states': 'US',
    'united kingdom': 'GB',
    canada: 'CA',
    germany: 'DE',
    france: 'FR',
    netherlands: 'NL',
    spain: 'ES',
    italy: 'IT',
    australia: 'AU',
    'new zealand': 'NZ',
    sweden: 'SE',
    norway: 'NO',
    denmark: 'DK',
    finland: 'FI',
    switzerland: 'CH',
    ireland: 'IE',
    poland: 'PL',
    portugal: 'PT',
    brazil: 'BR',
    mexico: 'MX',
    india: 'IN',
    singapore: 'SG',
  }

  return map[country.toLowerCase()] ?? null
}

/**
 * Check if a board job should be marked as "unverified"
 * (company has ATS, was scraped recently, but this job doesn't appear in ATS)
 */
async function checkUnverifiedBoardJob(
  company: ResolvedCompany,
  input: ScrapedJobInput,
  dedupeKey: string,
): Promise<boolean> {
  if (!isBoardSource(input.source)) return false
  if (!company.atsProvider) return false
  if (!company.lastScrapedAt) return false

  const daysSinceAtsScrape =
    (Date.now() - company.lastScrapedAt.getTime()) / (1000 * 60 * 60 * 24)
  if (daysSinceAtsScrape > ATS_RECENT_DAYS) return false

  const atsJobExists = await prisma.job.findFirst({
    where: {
      companyId: company.id,
      dedupeKey,
      source: { startsWith: 'ats:' },
      isExpired: false,
    },
  })

  return !atsJobExists
}

// =============================================================================
// Batch Ingestion Helper
// =============================================================================

/**
 * Ingest multiple jobs and return aggregated stats.
 */
export async function ingestJobs(jobs: ScrapedJobInput[]): Promise<IngestStats> {
  const stats: IngestStats = {
    created: 0,
    updated: 0,
    upgraded: 0,
    skipped: 0,
    errors: 0,
  }

  for (const job of jobs) {
    const result = await ingestJob(job)
    switch (result.status) {
      case 'created':
        stats.created++
        break
      case 'updated':
        stats.updated++
        break
      case 'upgraded':
        stats.upgraded++
        break
      case 'skipped':
        stats.skipped++
        break
      case 'error':
        stats.errors++
        break
    }
  }

  return stats
}

// =============================================================================
// Exports (match your current exports)
// =============================================================================

export { createEmptyStats, mergeStats } from './types'
export type { ScrapedJobInput, IngestResult, IngestStats } from './types'
