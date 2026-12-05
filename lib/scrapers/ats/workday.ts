import type { ATSResult, AtsJob } from './types'
import { inferCurrencyFromSalaryText } from './salaryCurrency'
import { fetchWithBackoff } from '../utils/fetchWithBackoff'

const USER_AGENT = 'SixFigureJobs/1.0 (+job-board-scraper)'
const TIMEOUT_MS = 15000
// Workday's job search answers 400 Bad Request above 20 per page (checked 2026-11-09 on zoom.wd5: 20 -> 200, 21 -> 400),
// so with 100 every Workday board failed on its first request.
const PAGE_SIZE = 20
// Two job pages at a time: with four (and several tenants at once) every Workday board answered 429 from the daily
// sync on 2026-11-10.
const DETAIL_CONCURRENCY = 2
// Job pages refused with 429 after their 3 tries (0.5 and 1 s apart) are asked again once the board's other pages are read,
// after a pause, one at a time. In the 2026-12-05 scrape 901 job pages got a 429, 746 of them went through on a quick retry
// and 155 (on 43 boards, up to 28 on one) were lost: their jobs were neither refreshed nor added. The second pass stops
// at the first page still refused, and ends 60 s into the board, well inside the scrape's 90 s per board
// (DEFAULT_ATS_TIMEOUT_MS in scripts/dailyScrapeV2.ts), past which the whole board would be lost.
const RATE_LIMITED_PAUSE_MS = 5000
const RATE_LIMITED_PASS_UNTIL_MS = 60_000

type WorkdayContext = {
  origin: string
  tenant: string
  siteId: string
}

type WorkdayListingResponse = {
  total?: number
  jobPostings?: WorkdayListingJob[]
}

type WorkdayListingJob = {
  title?: string
  externalPath?: string
  locationsText?: string
  postedOn?: string
  bulletFields?: string[]
}

type WorkdayDetailResponse = {
  jobPostingInfo?: {
    id?: string
    title?: string
    jobDescription?: string
    location?: string
    postedOn?: string
    startDate?: string
    timeType?: string
    /** Work arrangement, published by some tenants only ("Remote", "Hybrid", "Flex", "Onsite", "Office - Flexible"…). */
    remoteType?: string
    jobReqId?: string
    jobPostingId?: string
    externalUrl?: string
    jobRequisitionLocation?: {
      descriptor?: string
      country?: {
        alpha2Code?: string
        descriptor?: string
      }
    }
  }
}

type WorkdayMappedDetail = {
  summary: WorkdayListingJob
  detail: NonNullable<WorkdayDetailResponse['jobPostingInfo']> | null
}

function looksLikeLocale(value: string | undefined): boolean {
  if (!value) return false
  return /^[a-z]{2}(?:-[A-Z]{2})?$/.test(value)
}

function normalizeWorkdayUrl(rawUrl: string): string {
  const url = new URL(rawUrl)
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

function extractContextFromUrl(rawUrl: string): WorkdayContext | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }

  const hostname = url.hostname.toLowerCase()
  if (!hostname.includes('myworkdayjobs.com') && !hostname.includes('workdayjobs.com')) {
    return null
  }

  const parts = url.pathname.split('/').filter(Boolean)
  const cxsIndex = parts.indexOf('cxs')
  if (cxsIndex >= 0 && parts.length > cxsIndex + 2) {
    return {
      origin: url.origin,
      tenant: parts[cxsIndex + 1],
      siteId: parts[cxsIndex + 2],
    }
  }

  const tenant = hostname.split('.')[0]
  if (!tenant) return null

  let siteId: string | null = null
  const jobIndex = parts.findIndex((part) => part === 'job' || part === 'details')
  if (jobIndex > 0) {
    siteId = parts[jobIndex - 1] ?? null
  } else if (parts.length >= 2 && looksLikeLocale(parts[0])) {
    siteId = parts[1] ?? null
  } else if (parts.length >= 1) {
    siteId = parts[0] ?? null
  }

  if (!siteId) return null

  return {
    origin: url.origin,
    tenant,
    siteId,
  }
}

function extractContextFromHtml(html: string, fallbackOrigin: string): WorkdayContext | null {
  const tenant = html.match(/tenant:\s*"([^"]+)"/i)?.[1]
  const siteId = html.match(/siteId:\s*"([^"]+)"/i)?.[1]
  if (!tenant || !siteId) return null
  return {
    origin: fallbackOrigin,
    tenant,
    siteId,
  }
}

// Workday-tagged wrapper around the shared scraper fetch helper. The
// previous custom retry loop ignored Retry-After. Workday tenants can
// rate-limit aggressively when scraped during their cron windows.
async function fetchTextWithRetry(
  url: string,
  init: RequestInit = {},
  attempts = 4,
  timeoutMs = TIMEOUT_MS,
): Promise<string> {
  const method = (typeof init.method === 'string' ? init.method : 'GET').toUpperCase()
  const callerHeaders =
    init.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)
      ? (init.headers as Record<string, string>)
      : {}
  const res = await fetchWithBackoff(url, {
    method,
    attempts,
    timeoutMs,
    body: (init.body as BodyInit | null | undefined) ?? undefined,
    headers: { 'User-Agent': USER_AGENT, ...callerHeaders },
    onRetry: (info) =>
      console.warn(
        `[Workday] retry ${info.attempt}/${info.attempts} for ${info.url} in ${info.delayMs}ms (${info.reason})`,
      ),
  })
  if (!res.ok) {
    // Discard the unread body: left paused, it crashed undici when the server closed the connection (2026-11-10).
    await res.body?.cancel().catch(() => undefined)
    throw Object.assign(new Error(`HTTP ${res.status} ${res.statusText}`), { status: res.status })
  }
  return res.text()
}

async function fetchJsonWithRetry<T>(
  url: string,
  init: RequestInit,
  attempts = 3,
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  const text = await fetchTextWithRetry(
    url,
    {
      ...init,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    },
    attempts,
    timeoutMs,
  )

  return JSON.parse(text) as T
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const output: R[] = new Array(items.length)
  let index = 0

  const workers = new Array(Math.max(1, Math.min(limit, items.length)))
    .fill(0)
    .map(async () => {
      while (index < items.length) {
        const currentIndex = index++
        output[currentIndex] = await mapper(items[currentIndex], currentIndex)
      }
    })

  await Promise.all(workers)
  return output
}

function stripHtml(html: string): string {
  return (html || '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractSalarySnippet(text: string): string | null {
  const label = /(salary|pay|compensation|base\s+salary)\s*(?:range)?\s*[:\-]?/i.exec(text)
  if (!label || label.index == null) return null
  const start = label.index
  const end = Math.min(text.length, label.index + 900)
  return text.slice(start, end).trim() || null
}

function parseSalaryRangeFromText(
  text: string,
  locationText: string | null | undefined,
  countryCode: string | null | undefined,
): {
  salaryMin: number | null
  salaryMax: number | null
  salaryCurrency: string | null
  salaryInterval: string | null
  salaryRaw: string | null
} {
  // Retirement plans ("401k", "401(k)", "403(b)", "457(b)") are not pay: "401k" was read as $401,000 on Chewy's
  // vet-care postings (2026-11-09). Remove them before reading numbers.
  const salarySnippet = (extractSalarySnippet(text) ?? text).replace(/\b(?:401|403|457)\s*\(?\s*[kb]\s*\)?/gi, ' ')
  const lower = salarySnippet.toLowerCase()
  const interval =
    /\/\s*hour|per\s*hour|\bhr\b/.test(lower)
      ? 'hour'
      : /\/\s*month|per\s*month/.test(lower)
        ? 'month'
        : /\/\s*week|per\s*week/.test(lower)
          ? 'week'
          : /\/\s*day|per\s*day/.test(lower)
            ? 'day'
            : 'year'

  const numbers: number[] = []

  for (const match of salarySnippet.matchAll(/(\d+(?:\.\d+)?)\s*k\b/gi)) {
    const value = Number(match[1])
    if (Number.isFinite(value)) numbers.push(Math.round(value * 1000))
  }

  for (const match of salarySnippet.matchAll(/\b(\d{1,3}(?:,\d{3})+|\d{5,})\b/g)) {
    const value = Number(match[1].replace(/,/g, ''))
    if (Number.isFinite(value)) numbers.push(value)
  }

  const unique = Array.from(new Set(numbers))
    .filter((value) => value >= 1000)
    .sort((a, b) => a - b)

  return {
    salaryMin: unique[0] ?? null,
    salaryMax: unique[1] ?? null,
    salaryCurrency: inferCurrencyFromSalaryText(salarySnippet, { locationText, countryCode }),
    salaryInterval: unique.length ? interval : null,
    salaryRaw: unique.length ? salarySnippet : null,
  }
}

function parsePostedOn(text: string | null | undefined): Date | null {
  if (!text) return null

  const now = new Date()
  const value = text.trim().toLowerCase()

  if (value === 'posted today') return now
  if (value === 'posted yesterday') return new Date(now.getTime() - 24 * 60 * 60 * 1000)

  const days = value.match(/posted\s+(\d+)\s+day/)
  if (days) {
    return new Date(now.getTime() - Number(days[1]) * 24 * 60 * 60 * 1000)
  }

  const weeks = value.match(/posted\s+(\d+)\s+week/)
  if (weeks) {
    return new Date(now.getTime() - Number(weeks[1]) * 7 * 24 * 60 * 60 * 1000)
  }

  return null
}

/**
 * The tenant and site read from the careers page. Only when the URL does not name them, or the job API turned down the
 * ones the URL gives (see scrapeWorkdayBoard): that page is the request Workday answered 429 most often (149 of 278
 * retries in the 2026-12-05 scrape), and 47 of the 72 boards that got a 429 never got past it.
 */
async function resolveContextFromPage(atsUrl: string): Promise<WorkdayContext> {
  const direct = extractContextFromUrl(atsUrl)
  const normalizedUrl = normalizeWorkdayUrl(atsUrl)
  const origin = direct?.origin ?? new URL(atsUrl).origin
  const html = await fetchTextWithRetry(normalizedUrl, {
    method: 'GET',
    headers: {
      Accept: 'text/html',
    },
  })

  const fromHtml = extractContextFromHtml(html, origin)
  if (fromHtml) return fromHtml
  if (direct?.siteId) return direct

  throw new Error(`[Workday] Could not resolve tenant/site from atsUrl=${atsUrl}`)
}

async function resolveContext(atsUrl: string): Promise<WorkdayContext> {
  const direct = extractContextFromUrl(atsUrl)
  if (atsUrl.includes('/wday/cxs/') && direct?.siteId) return direct
  return resolveContextFromPage(atsUrl)
}

function buildApiBase(context: WorkdayContext): string {
  return `${context.origin}/wday/cxs/${context.tenant}/${context.siteId}`
}

function extractExternalPathFromUrl(
  rawUrl: string,
  siteId: string,
): string | null {
  try {
    const url = new URL(rawUrl)
    const parts = url.pathname.split('/').filter(Boolean)

    const jobIndex = parts.findIndex((part) => part === 'job' || part === 'details')
    if (jobIndex >= 0) {
      return `/${parts.slice(jobIndex).join('/')}`
    }

    const siteIndex = parts.findIndex((part) => part === siteId)
    if (siteIndex >= 0 && parts.length > siteIndex + 1) {
      return `/${parts.slice(siteIndex + 1).join('/')}`
    }

    return null
  } catch {
    return null
  }
}

/**
 * A Workday `remoteType` as our work mode (pure). 10 of the 33 Workday employers we read publish it (checked 2026-11-25:
 * Salesforce, Cisco, Workday, eBay, Zillow, Etsy, Henry Schein, Dexcom, Solventum, Visa); each names its own values.
 * Values that do not say where the work is done ("Field", "Open to Remote") give null, as does any value not listed.
 */
export function workplaceFromWorkday(value: string | null | undefined): AtsJob['workplaceType'] {
  const v = String(value ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()
  if (/^(?:fully )?remote$|^work from home$|^virtual$/.test(v)) return 'remote'
  if (/^(?:hybrid|flex|flexible|partially remote|office flexible)$/.test(v)) return 'hybrid'
  if (/^(?:fully )?on ?site$|^(?:in )?office(?: full time)?$|^assigned desk$|^non desk$/.test(v)) return 'onsite'
  return null
}

function mapWorkdayDetailToJob(
  context: WorkdayContext,
  mapped: WorkdayMappedDetail,
): AtsJob {
  const { summary, detail } = mapped
  const descriptionHtml = detail?.jobDescription ?? null
  const descriptionText = descriptionHtml ? stripHtml(descriptionHtml) : ''
  const locationText =
    detail?.location ??
    summary.locationsText ??
    detail?.jobRequisitionLocation?.descriptor ??
    null
  const countryCode = detail?.jobRequisitionLocation?.country?.alpha2Code ?? null
  const workplaceType = workplaceFromWorkday(detail?.remoteType)
  const parsedSalary = descriptionText
    ? parseSalaryRangeFromText(descriptionText, locationText, countryCode)
    : {
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryInterval: null,
        salaryRaw: null,
      }

  const postedAt =
    parsePostedOn(detail?.postedOn) ||
    parsePostedOn(summary.postedOn) ||
    null

  // Requisition numbers ("R1005314", "JR19876") are counted per employer, so two Workday employers can share one;
  // without the tenant the second employer's job would land on the first one's row (job id is source + externalId).
  const reqId =
    detail?.jobReqId ||
    detail?.jobPostingId ||
    detail?.id ||
    summary.externalPath ||
    summary.title ||
    'unknown'
  return {
    externalId: `${context.tenant}:${reqId}`,
    title: detail?.title || summary.title || 'Untitled',
    url:
      detail?.externalUrl ||
      `${context.origin}/${context.siteId}${summary.externalPath || ''}`,
    locationText,
    countryCode,
    // The tenant's own work arrangement decides when it publishes one; otherwise the location text, as before.
    workplaceType,
    remote: workplaceType
      ? workplaceType === 'remote'
      : locationText?.toLowerCase().includes('remote') ||
        locationText?.toLowerCase().includes('anywhere') ||
        false,

    salaryMin: parsedSalary.salaryMin,
    salaryMax: parsedSalary.salaryMax,
    salaryCurrency: parsedSalary.salaryCurrency,
    salaryInterval: parsedSalary.salaryInterval,
    salaryRaw: parsedSalary.salaryRaw,

    employmentType: detail?.timeType ?? null,
    descriptionHtml,
    roleSlug: null,
    baseRoleSlug: null,
    seniority: null,
    discipline: null,
    isManager: false,

    postedAt,
    updatedAt: postedAt,
    raw: {
      summary,
      detail,
    },
  }
}

async function listJobs(apiBase: string): Promise<WorkdayListingJob[]> {
  const summaries: WorkdayListingJob[] = []
  let offset = 0
  let total = Number.POSITIVE_INFINITY
  while (offset < total) {
    const page = await fetchJsonWithRetry<WorkdayListingResponse>(
      `${apiBase}/jobs`,
      {
        method: 'POST',
        body: JSON.stringify({
          appliedFacets: {},
          limit: PAGE_SIZE,
          offset,
          searchText: '',
        }),
      },
    )

    const jobPostings = Array.isArray(page.jobPostings) ? page.jobPostings : []
    // Workday reports the real total on the first page only and `total: 0` on later ones (offset 20 -> 0 on zoom.wd5),
    // which ended the loop after the second page: keep the first non-zero total.
    const reported = Number(page.total ?? 0)
    if (reported > 0) total = reported
    else if (!Number.isFinite(total)) total = jobPostings.length
    if (!jobPostings.length) break

    summaries.push(...jobPostings)

    offset += PAGE_SIZE
    if (jobPostings.length < PAGE_SIZE) break
  }
  return summaries
}

/** A refusal of the tenant or site itself (400, 404, 422 …), not a rate limit or a server error. */
function isRejectedBoard(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429
}

/**
 * The board's jobs and the tenant and site they came from. The URL's own tenant and site are tried first, with no request
 * for the careers page; the page is read only when the job API turns them down or finds no job under them (a guessed site
 * such as "search" in 3m.wd1.myworkdayjobs.com/search), and its tenant and site are then used, as before.
 */
async function scrapeWorkdayBoard(atsUrl: string): Promise<{ context: WorkdayContext; jobs: AtsJob[] }> {
  const startedAt = Date.now()
  const fromUrl = extractContextFromUrl(atsUrl)
  const isApiUrl = atsUrl.includes('/wday/cxs/')
  // A host name cannot hold "_", so a tenant such as osv_rubicon is served at osv-rubicon.wd5.myworkdayjobs.com (Magnite,
  // the one board out of 217 whose stored job ids name another tenant than its URL's host, database audit 2026-12-05): with
  // a hyphen the tenant is not known from the URL, and a wrong one would give the board's jobs new ids.
  const guessed = Boolean(fromUrl) && !isApiUrl && !fromUrl!.tenant.includes('-')
  let context = fromUrl && (isApiUrl || guessed) ? fromUrl : await resolveContext(atsUrl)

  // The careers page's tenant and site, when they differ from the ones tried; null when they are the same.
  const otherContextFromPage = async (): Promise<WorkdayContext | null> => {
    const fromPage = await resolveContextFromPage(atsUrl)
    return fromPage.tenant !== context.tenant || fromPage.siteId !== context.siteId ? fromPage : null
  }

  let summaries: WorkdayListingJob[]
  try {
    summaries = await listJobs(buildApiBase(context))
    if (guessed && summaries.length === 0) {
      const fromPage = await otherContextFromPage()
      if (fromPage) {
        context = fromPage
        summaries = await listJobs(buildApiBase(context))
      }
    }
  } catch (error) {
    const fromPage = guessed && isRejectedBoard(error) ? await otherContextFromPage() : null
    if (!fromPage) return { context, jobs: await scrapeSingleJob(atsUrl, context, error) }
    context = fromPage
    summaries = await listJobs(buildApiBase(context))
  }

  return { context, jobs: await fetchDetails(context, summaries, startedAt) }
}

/** The one job a job link names, when its board's list cannot be read; otherwise the list's error. */
async function scrapeSingleJob(atsUrl: string, context: WorkdayContext, error: unknown): Promise<AtsJob[]> {
  const externalPath = extractExternalPathFromUrl(atsUrl, context.siteId)
  if (!externalPath) {
    throw error
  }

  const detail = await fetchJsonWithRetry<WorkdayDetailResponse>(
    `${buildApiBase(context)}${externalPath}`,
    {
      method: 'GET',
    },
  )

  return [
    mapWorkdayDetailToJob(context, {
      summary: {
        title: detail.jobPostingInfo?.title,
        externalPath,
        locationsText: detail.jobPostingInfo?.location,
        postedOn: detail.jobPostingInfo?.postedOn,
        bulletFields: detail.jobPostingInfo?.jobReqId
          ? [detail.jobPostingInfo.jobReqId]
          : [],
      },
      detail: detail.jobPostingInfo ?? null,
    }),
  ]
}

async function fetchDetails(context: WorkdayContext, summaries: WorkdayListingJob[], boardStartedAt: number): Promise<AtsJob[]> {
  const apiBase = buildApiBase(context)
  const failedDetails = new Map<number, string>()
  const rateLimited: number[] = []
  const jobs = summaries.filter(
    (job): job is WorkdayListingJob & { externalPath: string } =>
      typeof job.externalPath === 'string' && job.externalPath.startsWith('/'),
  )
  const fetchDetail = async (job: (typeof jobs)[number]) => {
    const detail = await fetchJsonWithRetry<WorkdayDetailResponse>(`${apiBase}${job.externalPath}`, { method: 'GET' })
    return { summary: job, detail: detail.jobPostingInfo ?? null }
  }
  const describe = (index: number, error: unknown) =>
    `${jobs[index].externalPath}: ${error instanceof Error ? error.message : String(error)}`
  const details = await mapLimit(jobs, DETAIL_CONCURRENCY, async (job, index) => {
    // One job's page failing (taken down between the list and this request: HTTP 404, or a timeout) skips that job.
    // It used to fail the whole board: Intel's 2026-11-11 sync lost 135 s of work to one 404.
    try {
      return await fetchDetail(job)
    } catch (error) {
      if ((error as { status?: number })?.status === 429) rateLimited.push(index)
      failedDetails.set(index, describe(index, error))
      return null
    }
  })

  if (rateLimited.length && Date.now() + RATE_LIMITED_PAUSE_MS < boardStartedAt + RATE_LIMITED_PASS_UNTIL_MS) {
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMITED_PAUSE_MS))
    let recovered = 0
    for (const index of rateLimited.sort((a, b) => a - b)) {
      if (Date.now() >= boardStartedAt + RATE_LIMITED_PASS_UNTIL_MS) break
      try {
        details[index] = await fetchDetail(jobs[index])
        failedDetails.delete(index)
        recovered++
      } catch (error) {
        failedDetails.set(index, describe(index, error))
        if ((error as { status?: number })?.status === 429) break
      }
    }
    console.warn(`[Workday] ${context.tenant}: ${recovered} of ${rateLimited.length} job page(s) refused with 429 read after a pause`)
  }
  if (failedDetails.size) {
    const [first] = failedDetails.values()
    console.warn(`[Workday] ${context.tenant}: skipped ${failedDetails.size} job page(s) that failed, e.g. ${first}`)
  }

  return details
    .filter((mapped): mapped is NonNullable<typeof mapped> => mapped !== null)
    .map((mapped): AtsJob => mapWorkdayDetailToJob(context, mapped))
}

export async function scrapeWorkday(atsUrl: string): Promise<AtsJob[]> {
  return (await scrapeWorkdayBoard(atsUrl)).jobs
}

// One pass over the board: it used to read the careers page twice per board (here for the tenant name, then again in
// scrapeWorkday), doubling the request Workday answered 429 most often.
export async function scrapeWorkdayResult(atsUrl: string): Promise<ATSResult> {
  try {
    const { context, jobs } = await scrapeWorkdayBoard(atsUrl)
    return {
      success: true,
      source: 'workday',
      company: `${context.tenant}/${context.siteId}`,
      atsUrl,
      jobs,
    }
  } catch (error: any) {
    return {
      success: false,
      source: 'workday',
      atsUrl,
      error: error?.message || String(error),
    }
  }
}
