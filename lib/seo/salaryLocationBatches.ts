// lib/seo/salaryLocationBatches.ts
//
// Batched release of the salary pages by country and city (/salary/<role>/<country> and /salary/<role>/<country>/<city>),
// as the pSEO pages are released (lib/seo/pseoBatches.ts): owner's request, 2026-12-05, "do these for all other top 100
// countries and cities as well, but don't index all pages, instead in batches like others". Spain went first (#315).
// A page is released only when BOTH hold, so the sitemap and the page never disagree:
//   - its batch is released (a city page also needs a curated city), and it clears its own 5-listing gate (the page's
//     robots tag then says `index`), and
//   - the sitemap file for its batch lists it (/sitemap-salary-batch/<n>.xml, from the same rule).
// Each batch has its own sitemap file, so Search Console reports indexing per batch.
//
// Release control (env, read at call time, no deploy needed):
//   SALARY_LOCATION_RELEASED_BATCH=<n>      highest released batch, default 1 (clamped to 1..SALARY_LOCATION_BATCH_COUNT)
//   SALARY_LOCATION_BATCH_SCHEDULE=<dates>  optional comma-separated ISO dates; batch 2 is released on the first date,
//                                           batch 3 on the second, and so on. The higher of the two controls wins.
//   SITEMAP_WAVE=<n>                        none is released before wave 5 (as for the pSEO batches).
// Raise it when Search Console shows most of the current batch indexed (as for SITEMAP_WAVE).
//
// The batch is static (no data lookups): a country's country pages, or its city pages, belong to one batch. Sizes are
// from the 2026-12-05 `database audit` (run 47453862005, scripts/auditSalaryLocationPages.ts): of the 46 countries with
// live jobs, 16 had a page with 5+ listings, 427 country pages and 1,002 city pages in all, most of them in the US. So
// small markets go first, country pages before city pages, and the US last. A country with no page yet is still placed
// in a batch: its pages are released once they reach 5 listings. Every other country (India, Luxembourg, Poland, Japan
// ... "the top 100 countries", owner's request 2026-12-05) is in the last two batches, `*` and `*:cities`, under its
// English name (salaryCountrySlug in lib/seo/countrySlug.ts); their pages exist from now on and stay `noindex` until then.
//
// City pages: only the curated cities (CITY_TARGETS, one slug per city) are released. The listings spell one city
// several ways ("london", "london-area", "greater-london"; "wien" and "vienna"), and releasing each spelling would put
// near-duplicate pages in front of Google.

import { normalizeCountryCode } from '../location/country'
import { CITY_TARGETS } from './pseoTargets'
import { LONG_TAIL_WAVE, getSitemapWave } from './sitemapWaves'

/** `XX` = the country pages of XX; `XX:cities` = its city pages; `*` and `*:cities` = those of every other country. */
export const SALARY_LOCATION_BATCHES: ReadonlyArray<ReadonlyArray<string>> = [
  // 1 (released 2026-12-05): Spain, 3 country pages and 2 city pages.
  ['ES', 'ES:cities'],
  // 2: country pages of the smaller markets, about 76 (GB 37, AU 11, FR 8, IE 6, NL 5, AT 4, IT 3, BE 1, SG 1; none
  // yet in PT, DK, SE, FI, NO, NZ).
  ['GB', 'AU', 'FR', 'IE', 'NL', 'AT', 'IT', 'BE', 'SG', 'PT', 'DK', 'SE', 'FI', 'NO', 'NZ'],
  // 3: country pages of Canada, Germany and Switzerland, about 115 (46, 43, 26).
  ['CA', 'DE', 'CH'],
  // 4: country pages of the US, about 231.
  ['US'],
  // 5: city pages of every country above but the US (curated cities only).
  [
    'GB:cities', 'AU:cities', 'FR:cities', 'IE:cities', 'NL:cities', 'AT:cities', 'IT:cities', 'BE:cities', 'SG:cities',
    'PT:cities', 'DK:cities', 'SE:cities', 'FI:cities', 'NO:cities', 'NZ:cities', 'CA:cities', 'DE:cities', 'CH:cities',
  ],
  // 6: city pages of the US (curated cities only; new-york 61, san-francisco 46, chicago 26, boston 17, austin 15 ...).
  ['US:cities'],
  // 7: country pages of every other country (`*`: any ISO country not listed above; the 2026-12-05 audit found 1 page
  // or none each: IN, LU, PL, JP ...).
  ['*'],
  // 8: city pages of every other country (curated cities only: Bangalore, Warsaw, Prague, Tokyo, Hong Kong, Tel Aviv,
  // Dubai ...).
  ['*:cities'],
]

/** The keys `*` and `*:cities` stand for every ISO country not named in a batch. */
export const OTHER_COUNTRIES = '*'

export const SALARY_LOCATION_BATCH_COUNT = SALARY_LOCATION_BATCHES.length

const BATCH_OF = new Map<string, number>(
  SALARY_LOCATION_BATCHES.flatMap((keys, i) => keys.map((key) => [key, i + 1] as const)),
)

/** True for a country named in a batch (not one of the `*` countries). */
export function isNamedSalaryLocationCountry(countryCode: string): boolean {
  return BATCH_OF.has(String(countryCode || '').toUpperCase().trim())
}

/** The batch of a country's country pages, or of its city pages; null for a value that is not an ISO country code. */
export function getSalaryLocationBatch(countryCode: string, city: boolean): number | null {
  const code = normalizeCountryCode(countryCode)
  if (!code) return null
  const key = isNamedSalaryLocationCountry(code) ? code : OTHER_COUNTRIES
  return BATCH_OF.get(city ? `${key}:cities` : key) ?? null
}

function clampBatch(n: number): number {
  if (!Number.isFinite(n)) return 1
  return Math.min(SALARY_LOCATION_BATCH_COUNT, Math.max(1, Math.trunc(n)))
}

/**
 * Highest released batch now: the manual variable or the schedule, whichever is further along. 0 (none) before sitemap
 * wave 5, where the pSEO batches start too (lib/seo/sitemapWaves.ts).
 */
export function getReleasedSalaryLocationBatch(now: number = Date.now()): number {
  if (getSitemapWave() < LONG_TAIL_WAVE) return 0
  const manual = clampBatch(Number.parseInt(process.env.SALARY_LOCATION_RELEASED_BATCH ?? '1', 10))
  const dates = String(process.env.SALARY_LOCATION_BATCH_SCHEDULE ?? '')
    .split(',')
    .map((d) => Date.parse(d.trim()))
    .filter((t) => Number.isFinite(t))
  const scheduled = clampBatch(1 + dates.filter((t) => t <= now).length)
  return Math.max(manual, scheduled)
}

// "other" is the catch-all role: its page matched every role slug containing "other" and read "Other Salary in Spain"
// (live and `index` on 2026-12-05 after #315). Never a salary page of its own (as in lib/roles/topRolePages.ts).
const CATCH_ALL_ROLES = new Set(['other'])

/** False for the catch-all role, which has no salary page by country or city. */
export function isSalaryLocationRole(roleSlug: string): boolean {
  return !CATCH_ALL_ROLES.has(String(roleSlug || '').toLowerCase().trim())
}

const CURATED_CITIES = new Set(CITY_TARGETS.map((c) => `${c.countryCode}:${c.slug}`))

/** True for a city in the curated list (CITY_TARGETS) of that country. */
export function isCuratedCity(countryCode: string, citySlug: string): boolean {
  return CURATED_CITIES.has(`${String(countryCode || '').toUpperCase().trim()}:${citySlug}`)
}

/**
 * True when /salary/<role>/<country> (citySlug null) or /salary/<role>/<country>/<city> is in a released batch, and, for
 * a city page, the city is a curated one. The page's 5-listing gate is checked separately.
 */
export function isSalaryLocationReleased(countryCode: string, citySlug: string | null, now: number = Date.now()): boolean {
  if (citySlug && !isCuratedCity(countryCode, citySlug)) return false
  const batch = getSalaryLocationBatch(countryCode, !!citySlug)
  return batch !== null && batch <= getReleasedSalaryLocationBatch(now)
}

/** Released batch numbers, each advertised in sitemap.xml as /sitemap-salary-batch/<n>.xml. */
export function getReleasedSalaryLocationBatchNumbers(now: number = Date.now()): number[] {
  return Array.from({ length: getReleasedSalaryLocationBatch(now) }, (_, i) => i + 1)
}
