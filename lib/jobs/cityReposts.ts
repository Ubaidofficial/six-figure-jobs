// lib/jobs/cityReposts.ts
//
// Jobgether lists one partner job once per city: "Creative Director (Video Ads) - Remote (Boston)", "... - Remote (San
// Diego)" and four more, each with its own Lever posting, the same pay and country, and the same text but for the city
// in "Our partner is looking for a Creative Director (Video Ads) based in Boston." On 2026-11-30, 91 of 300 live
// Jobgether job pages were such copies: near-identical pages that Google is unlikely to index more than once.
// Neither dedupe caught them: the ingest key holds the city, and lib/jobs/crossSourceDuplicates.ts keeps each distinct
// posting id (two real openings can share a title).
//
// Copies in different countries are not merged: each names a different eligible country in its JobPosting ("Head of
// Growth" was listed once for each of 24 European countries), as "Remote, United States" and "Remote, Canada" are two
// jobs in crossSourceDuplicates.
//
// Used twice with the same rule, so both keep the same copy: the freehire collection drops the copies before ingest
// (they are never created, nor revived by a refresh), and the self-heal (scripts/remediate-data-quality.ts) expires the
// copies already stored.
import { normalizeTitleForMatch } from '../ingest/dedupeHelpers'

/** Companies (folded names) that post one job once per city. */
const CITY_REPOST_COMPANIES = new Set(['jobgether'])

export type CityRepostCandidate = {
  company: string | null
  title: string
  countryCode?: string | null
  descriptionHtml?: string | null
  postedAt?: Date | null
  externalId: string | null
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** "Creative Director (Video Ads) - Remote (Boston)" and "ETL Developer Remote (Atlanta)": the city after "Remote". */
const CITY_AFTER_REMOTE = /\bremote\s*\([^()]*\)\s*$/i
/** The partner intro, the one sentence that names the city. */
const PARTNER_CITY_SENTENCE = /our partner is looking for [^.]*?\bbased in\b[^.]*\./i

/** What makes two copies one job, or null when the job is not from a company that posts per city (pure). */
export function cityRepostKey(job: CityRepostCandidate): string | null {
  if (!CITY_REPOST_COMPANIES.has(fold(job.company ?? ''))) return null
  const country = (job.countryCode ?? '').trim().toUpperCase()
  const text = fold(String(job.descriptionHtml ?? '').replace(/<[^>]+>/g, ' ').replace(PARTNER_CITY_SENTENCE, ' '))
  const title = normalizeTitleForMatch(job.title.replace(CITY_AFTER_REMOTE, ' '))
  if (!country || !text || !title) return null
  return `${title}::${country}::${text}`
}

/** The copies to drop: every copy but the first posted (then the lowest external id) of each job (pure). */
export function cityRepostsToDrop<T extends CityRepostCandidate>(jobs: T[]): T[] {
  const groups = new Map<string, T[]>()
  for (const job of jobs) {
    const key = cityRepostKey(job)
    if (key) groups.set(key, [...(groups.get(key) ?? []), job])
  }
  const drop: T[] = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const ranked = [...group].sort(
      (a, b) =>
        (a.postedAt?.getTime() ?? Infinity) - (b.postedAt?.getTime() ?? Infinity) ||
        String(a.externalId ?? '').localeCompare(String(b.externalId ?? '')),
    )
    drop.push(...ranked.slice(1))
  }
  return drop
}
