// lib/scrapers/ats/greenhouse.ts

import type { ATSResult, AtsJob } from './types'
import { countriesFromText, countryFromText } from '../../location/jobLocation'
import { fetchJsonWithBackoff } from '../utils/fetchWithBackoff'

interface GreenhouseLocation {
  name?: string
}

interface GreenhouseJob {
  id: number | string
  title: string
  absolute_url: string
  location?: GreenhouseLocation
  updated_at?: string
  /** When the job was first published: the board API's field is `first_published` (no `_at`). */
  first_published?: string
  first_published_at?: string
  // when content=true there are more fields; we treat them as "raw"
  [key: string]: any
}

interface GreenhouseJobsResponse {
  jobs: GreenhouseJob[]
}

type GreenhouseOffice = { name?: string | null; location?: string | { name?: string | null } | null }

const BARE_LOCATION = /^\s*(remote|hybrid)\s*$/i

/**
 * The job's location text, with the board's offices filling in a bare "Remote" or "Hybrid": "Remote US", "Remote - USA",
 * "Hybrid - Amsterdam, Netherlands". 136 listed Greenhouse jobs had no country on 2026-12-15 because the scraper read only
 * `location.name` (missing_country, database audit run 49567645651). Only when every office that names a country names the
 * same one, and only from a country stated in the office text: a city alone ("Atlanta, Georgia") is the employer's
 * address, not where a remote job is open, and never places it.
 */
export function greenhouseLocationText(job: { location?: { name?: string | null } | null; offices?: GreenhouseOffice[] | null }): string | null {
  const given = job.location?.name ?? null
  if (!given || !job.offices?.length) return given
  const bare = BARE_LOCATION.exec(given)
  // A remote location that states no country takes the office's too: "Pacific Time Zone (Remote)" with office "United
  // States (Remote)", "Anywhere UK; EMEA" with office "United Kingdom" (2026-12-15 database audit).
  // Not one that names countries already ("Remote, Canada; Remote, United States").
  const remoteNoCountry = /\b(?:remote|anywhere)\b/i.test(given) && !countryFromText(given) && countriesFromText(given).length === 0
  if (!bare && !remoteNoCountry) return given
  const word = bare ? bare[1].toLowerCase() : 'remote'
  const placed: Array<{ text: string; country: string }> = []
  for (const office of job.offices) {
    const location = typeof office.location === 'string' ? office.location : office.location?.name
    for (const text of [location, office.name]) {
      const t = text?.trim()
      // "Georgia" is a US state as well as a country: never read it alone.
      const country = t && !/\bgeorgia\b/i.test(t) ? countryFromText(t) : null
      if (t && country) placed.push({ text: t, country })
    }
  }
  if (!placed.length || new Set(placed.map((p) => p.country)).size !== 1) return given
  const has = (t: string, w: string) => new RegExp(`\\b${w}\\b`, 'i').test(t)
  const byLength = (a: { text: string }, b: { text: string }) => a.text.length - b.text.length
  // An office that says the work mode ("Remote US") reads best on its own; a hybrid job never takes a "Remote …" office.
  const pick =
    placed.filter((p) => has(p.text, word)).sort(byLength)[0] ??
    placed.filter((p) => word !== 'hybrid' || !has(p.text, 'remote')).sort(byLength)[0]
  if (!pick) return given
  return has(pick.text, word) ? pick.text : `${given.trim()} - ${pick.text}`
}

/**
 * Extract the Greenhouse "board slug" from various possible atsUrl formats.
 *
 * Examples it should handle:
 *  - https://boards.greenhouse.io/scaleai
 *  - https://boards.greenhouse.io/scaleai/jobs/123
 *  - https://boards.greenhouse.io/embed/job_board?for=scaleai
 *  - https://boards-api.greenhouse.io/v1/boards/scaleai/jobs
 */
export function extractBoardSlug(atsUrl: string): string | null {
  let url: URL
  try {
    url = new URL(atsUrl)
  } catch {
    return null
  }

  const host = url.hostname.toLowerCase()
  const path = url.pathname.replace(/\/+$/, '')

  // embed job board: ?for=scaleai
  const forParam = url.searchParams.get('for')
  if (forParam) {
    return forParam
  }

  const parts = path.split('/').filter(Boolean)

  // boards-api.greenhouse.io/v1/boards/:slug/...
  if (host === 'boards-api.greenhouse.io') {
    const boardsIndex = parts.indexOf('boards')
    if (boardsIndex >= 0 && parts.length > boardsIndex + 1) {
      return parts[boardsIndex + 1]
    }
  }

  // boards.greenhouse.io/:slug/...
  if (host === 'boards.greenhouse.io') {
    if (parts.length > 0) {
      return parts[0]
    }
  }

  // job-boards.greenhouse.io/:slug/...
  if (host === 'job-boards.greenhouse.io') {
    if (parts.length > 0) {
      return parts[0]
    }
  }

  return null
}

// Greenhouse-tagged wrapper around the shared scraper fetch helper. We use the
// shared util so 429 / Retry-After / transient 5xx behavior matches every other
// ATS — Greenhouse previously did blind linear backoff and ignored Retry-After.
async function fetchJsonWithRetry<T>(
  url: string,
  attempts = 4,
  timeoutMs = 15000,
): Promise<T> {
  return fetchJsonWithBackoff<T>(url, {
    attempts,
    timeoutMs,
    onRetry: (info) =>
      console.warn(
        `[Greenhouse] retry ${info.attempt}/${info.attempts} for ${info.url} in ${info.delayMs}ms (${info.reason})`,
      ),
  })
}

/**
 * Scrape jobs from a Greenhouse board.
 *
 * IMPORTANT: we use `content=true` so each job in `raw` has full HTML
 * (job description, including salary text). Ingest will pull descriptionHtml
 * from `raw.content`.
 */
export async function scrapeGreenhouse(atsUrl: string): Promise<AtsJob[]> {
  const boardSlug = extractBoardSlug(atsUrl)

  if (!boardSlug) {
    throw new Error(`Could not extract board slug from atsUrl=${atsUrl}`)
  }

  const apiUrl = `https://boards-api.greenhouse.io/v1/boards/${boardSlug}/jobs?content=true`

  try {
    const data = await fetchJsonWithRetry<GreenhouseJobsResponse>(
      apiUrl,
      3,
      15000,
    )

    if (!data?.jobs?.length) {
      console.log(
        `[Greenhouse] No jobs returned for board=${boardSlug} (atsUrl=${atsUrl})`,
      )
      return []
    }

    const jobs: AtsJob[] = data.jobs.map((job) => {
      const externalId = String(job.id)
      const title = job.title || 'Untitled'
      const url = job.absolute_url
      const locationText = greenhouseLocationText(job)

      // `first_published_at` does not exist on the board API, so every Greenhouse job had no posting date and its
      // JobPosting datePosted fell back to the day we first stored it (seen live 2026-11-09).
      const firstPublished = job.first_published ?? job.first_published_at
      const postedAt = firstPublished ? new Date(firstPublished) : null
      const updatedAt = job.updated_at ? new Date(job.updated_at) : postedAt

      // Light "remote" hint; true normalization happens later.
      const locLower = locationText?.toLowerCase() || ''
      const remoteHint =
        locLower.includes('remote') ||
        locLower.includes('work from home') ||
        locLower.includes('anywhere')

      const atsJob: AtsJob = {
        externalId,
        title,
        url,
        locationText,
        remote: remoteHint,

        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryInterval: null,

        employmentType: null,
        descriptionHtml: job.content || null,  // EXTRACT FULL DESCRIPTION
        roleSlug: null,
        baseRoleSlug: null,
        seniority: 'unknown',
        discipline: null,
        isManager: false,

        postedAt,
        updatedAt,

        // We keep the full Greenhouse job (including `content`) here;
        // ingestFromAts pulls descriptionHtml + salary from this.
        raw: job,
      }

      return atsJob
    })

    console.log(
      `[Greenhouse] Fetched ${jobs.length} jobs for board=${boardSlug}`,
    )
    return jobs
  } catch (err: any) {
    const msg = err?.message || String(err)
    throw new Error(
      `[Greenhouse] Error fetching/parsing jobs for board=${boardSlug} (atsUrl=${atsUrl}): ${msg}`,
    )
  }
}

export async function scrapeGreenhouseResult(atsUrl: string): Promise<ATSResult> {
  const boardSlug = extractBoardSlug(atsUrl)
  if (!boardSlug) {
    return {
      success: false,
      source: 'greenhouse',
      atsUrl,
      error: 'Could not extract Greenhouse board slug',
    }
  }

  try {
    const jobs = await scrapeGreenhouse(atsUrl)
    return {
      success: true,
      source: 'greenhouse',
      company: boardSlug,
      atsUrl,
      jobs,
    }
  } catch (err: any) {
    return {
      success: false,
      source: 'greenhouse',
      company: boardSlug,
      atsUrl,
      error: err?.message || String(err),
    }
  }
}
