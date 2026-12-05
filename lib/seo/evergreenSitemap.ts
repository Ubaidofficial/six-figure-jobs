// Evergreen sitemap entries: pillar hubs, the Phase 1 role pages, salary guides, remote role pages, the blog and the
// (the pSEO pages unlocked by job count are served in released batches, see collectPseoBatchEntries).
//
// A sitemap should list exactly the pages that are indexable and canonical. Each page type below applies the SAME
// rule its own generateMetadata() uses, so a URL is advertised if and only if the page serves `index, follow`:
//   /jobs/<role>    isTier1Role && >= 3 live jobs && isPhaseIndexable            (app/jobs/[role]/page.tsx)
//   /salary/<role>  >= 1 live $100k+ posting                                     (app/salary/[role]/page.tsx)
//   /remote/<role>  isTier1Role && isRemoteRolePageIndexable && isPhaseIndexable (app/remote/[role]/page.tsx)
//   pSEO hubs       count >= PSEO hub / role threshold (lib/seo/pseoUnlock.ts), same counts as their pages
// (/salary/<role>/<country>[/<city>] are served by released batch: collectSalaryLocationBatchEntries.)
// `lastmod` is the newest job update behind the page (not the request time), so it only moves when content does.

import { prisma } from '../prisma'
import { BLOG_POSTS } from '../blog/posts'
import { FOUR_DAY_WEEK_MIN_JOBS_TO_INDEX, FOUR_DAY_WEEK_PATH, loadFourDayWeekListings } from '../jobs/fourDayWeek'
import { HIGH_PAYING_MIN_ROLES_TO_INDEX, loadHighPayingJobs } from '../jobs/highPayingJobs'
import { buildGlobalExclusionsWhere, buildHighSalaryEligibilityWhere, buildWhere } from '../jobs/queryJobs'
import { METHOD_CHANGELOG, METHOD_PATH } from '../research/method'
import { PAY_REPORT, PAY_REPORT_EDITIONS, editionPath } from '../research/payReport'
import { getAllCanonicalSlugs, getTier1Slugs, isTier1Role } from '../roles/canonicalSlugs'
import { looksLikeIdName } from '../companies/repairCompanyName'
import { locationGuideQuery } from '../salary/locationGuide'
import { normalizeCountryCode } from '../location/country'
import { salaryCountrySlug } from './countrySlug'
import { isCityPageIndexable, isRemoteRolePageIndexable, isSalaryRoleLocationPageIndexable } from './indexabilityGates'
import { PHASE_1_ROLE_SLUGS, isPhaseIndexable, isPhase2OrLater } from './indexingPhase'
import {
  OTHER_COUNTRIES,
  SALARY_LOCATION_BATCHES,
  getReleasedSalaryLocationBatch,
  isCuratedCity,
  isNamedSalaryLocationCountry,
  isSalaryLocationRole,
} from './salaryLocationBatches'
import { memoAsync } from '../cache/memo'
import { CITY_TARGETS, LEVEL_TARGETS, SKILL_TARGETS } from './pseoTargets'
import {
  PSEO_COMBO_SITEMAP_MIN_JOBS,
  isPseoUnlockEnabled,
  meetsPseoHubFloor,
  meetsPseoRoleFloor,
} from './pseoUnlock'
import { getPseoBatch, getReleasedBatchNumbers, getReleasedPseoBatch, isPseoBatchReleased } from './pseoBatches'
import { shouldAdvertiseSitemapFamily } from './sitemapPolicy'

export type SitemapEntry = { path: string; lastmod: Date | null }

const PILLAR_PATHS = ['/', '/jobs', '/salary', '/companies', '/remote', '/remote/companies']
// Trust and business pages (owner's request, 2026-11-22: part of the first sitemap wave). Static text with no known
// change date, so they carry no lastmod rather than an invented one.
const TRUST_PAGE_PATHS = ['/about', '/privacy', '/terms', '/post-a-job']
const MIN_ROLE_PAGE_JOBS = 3
const CACHE_TTL_MS = 60 * 60 * 1000

let cache: { at: number; entries: SitemapEntry[] } | null = null

/** Newest update among live jobs; null when the database cannot be reached (callers then omit `lastmod`). */
export async function getLatestJobUpdate(): Promise<Date | null> {
  try {
    const agg = await prisma.job.aggregate({ where: { isExpired: false }, _max: { createdAt: true } })
    return agg._max.createdAt ?? null
  } catch {
    return null
  }
}

export function getLatestBlogUpdate(): Date | null {
  const times = BLOG_POSTS.map((p) => new Date(p.updatedAt || p.publishedAt).getTime()).filter(Number.isFinite)
  return times.length ? new Date(Math.max(...times)) : null
}

async function countAndLatest(where: object): Promise<{ count: number; latest: Date | null }> {
  const agg = await prisma.job.aggregate({ where, _count: { _all: true }, _max: { createdAt: true } })
  return { count: agg._count._all, latest: agg._max.createdAt ?? null }
}

async function collectRoleEntries(role: string): Promise<SitemapEntry[]> {
  const entries: SitemapEntry[] = []
  const tier1 = isTier1Role(role)

  const [jobs, salary, remote] = await Promise.all([
    countAndLatest(buildWhere({ roleSlugs: [role], page: 1, pageSize: 1 })),
    countAndLatest({
      isExpired: false,
      roleSlug: role,
      AND: [
        buildHighSalaryEligibilityWhere(),
        buildGlobalExclusionsWhere(),
        { OR: [{ maxAnnual: { gte: BigInt(100_000) } }, { minAnnual: { gte: BigInt(100_000) } }] },
      ],
    }),
    countAndLatest(buildWhere({ roleSlugs: [role], remoteOnly: true, page: 1, pageSize: 1 })),
  ])

  if (tier1 && jobs.count >= MIN_ROLE_PAGE_JOBS && isPhaseIndexable({ roleSlug: role, pathname: `/jobs/${role}` })) {
    entries.push({ path: `/jobs/${role}`, lastmod: jobs.latest })
  }
  if (salary.count >= 1) {
    entries.push({ path: `/salary/${role}`, lastmod: salary.latest })
  }
  // When the dedicated remote family is advertised (phase 2+) it owns these URLs; avoid listing them twice.
  if (
    !shouldAdvertiseSitemapFamily('remote') &&
    tier1 &&
    isRemoteRolePageIndexable(remote.count) &&
    isPhaseIndexable({ roleSlug: role, pathname: `/remote/${role}` })
  ) {
    entries.push({ path: `/remote/${role}`, lastmod: remote.latest })
  }
  return entries
}

/**
 * The pages of one released salary batch (served at /sitemap-salary-batch/<n>.xml): for each country in it, its country
 * pages or its city pages that clear the listing gate, every canonical role. Empty when the batch is not released, so
 * an unreleased batch is never advertised. Each count uses the page's own filter and role match
 * (salaryLocationPagesForCountry), so a page is listed exactly when its robots tag is `index`; `lastmod` is the newest
 * of its own listings, so an entry moves when one is added. Kept for an hour and served stale while it refreshes; a
 * failed count throws, so the last complete list stays in place (memoAsync never caches a failure).
 */
export async function collectSalaryLocationBatchEntries(batch: number, now: number = Date.now()): Promise<SitemapEntry[]> {
  const keys = SALARY_LOCATION_BATCHES[batch - 1]
  if (!keys || batch > getReleasedSalaryLocationBatch(now)) return []
  return memoAsync(`salary-location-batch:${batch}`, CACHE_TTL_MS, async () => {
    const entries: SitemapEntry[] = []
    for (const key of keys) {
      const [code, part] = key.split(':')
      const city = part === 'cities'
      const codes = code === OTHER_COUNTRIES ? await otherSalaryCountries() : [code]
      for (const cc of codes) {
        const slug = salaryCountrySlug(cc)
        if (!slug) continue
        const pages = await salaryLocationPagesForCountry(cc, slug)
        // "/salary/<role>/<country>" splits into 4 parts, a city page into 5; the hubs are "/salary/country/<country>"
        // and "/salary/city/<city>". City pages and city hubs go with the country's city batch, and only curated cities
        // are released; the country hub goes with its country pages.
        entries.push(
          ...pages.filter((e) => {
            const parts = e.path.split('/')
            const citySlug = parts[2] === 'city' ? parts[3] : parts[2] === 'country' ? undefined : parts[4]
            return city ? !!citySlug && isCuratedCity(cc, citySlug) : !citySlug
          }),
        )
      }
    }
    return entries
  })
}

/** The `*` countries of the salary batches: the 100 with the most listed jobs among those no batch names. */
export async function otherSalaryCountries(): Promise<string[]> {
  const byCountry = await prisma.job.groupBy({
    by: ['countryCode'],
    where: buildWhere({ page: 1, pageSize: 1 }),
    _count: { _all: true },
  })
  return byCountry
    .flatMap((g) => {
      const cc = normalizeCountryCode(g.countryCode)
      return cc && !isNamedSalaryLocationCountry(cc) && salaryCountrySlug(cc) ? [{ cc, n: g._count._all }] : []
    })
    .sort((a, b) => b.n - a.n || a.cc.localeCompare(b.cc))
    .slice(0, 100)
    .map((g) => g.cc)
}

/**
 * Every /salary/<role>/<countrySlug>[/<city>] page of one country that clears its listing gate, released or not (the
 * caller applies the release rules; scripts/auditSalaryLocationPages.ts counts them all). A city page is listed only
 * with its country page, which always has at least as many listings. Then the country hub, /salary/country/<country>,
 * and the city hubs, /salary/city/<city>, of the country's curated cities (the only ones that have one), counted over
 * every role as the hub pages count them.
 */
export async function salaryLocationPagesForCountry(countryCode: string, countrySlug: string): Promise<SitemapEntry[]> {
  const entries: SitemapEntry[] = []
  // The page's filter without its role (applied per role below): the location and the local pay floor.
  const groups = await prisma.job.groupBy({
    by: ['roleSlug', 'citySlug'],
    where: buildWhere({ ...locationGuideQuery('', countryCode, null, 100_000), roleSlugs: undefined, page: 1, pageSize: 1 }),
    _count: { _all: true },
    _max: { createdAt: true },
  })
  for (const role of getAllCanonicalSlugs()) {
    if (!isSalaryLocationRole(role)) continue
    const country = { count: 0, latest: null as Date | null }
    const cities = new Map<string, { count: number; latest: Date | null }>()
    for (const g of groups) {
      if (!g.roleSlug || !g.roleSlug.includes(role)) continue
      const at = g._max.createdAt
      const add = (t: { count: number; latest: Date | null }) => {
        t.count += g._count._all
        if (at && (!t.latest || at > t.latest)) t.latest = at
      }
      add(country)
      // The page accepts only these city slugs (normalizeLocationSegments); never list an ATS id as a city.
      if (g.citySlug && /^[a-z0-9-]{2,80}$/.test(g.citySlug) && !looksLikeIdName(g.citySlug)) {
        const city = cities.get(g.citySlug) ?? { count: 0, latest: null }
        add(city)
        cities.set(g.citySlug, city)
      }
    }
    if (!isSalaryRoleLocationPageIndexable(country.count)) continue
    const path = `/salary/${role}/${countrySlug}`
    entries.push({ path, lastmod: country.latest })
    for (const [citySlug, city] of [...cities.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (isSalaryRoleLocationPageIndexable(city.count)) entries.push({ path: `${path}/${citySlug}`, lastmod: city.latest })
    }
  }
  // The country hub, /salary/country/<country>: every role together, as the page counts them.
  const all = { count: 0, latest: null as Date | null }
  for (const g of groups) {
    all.count += g._count._all
    const at = g._max.createdAt
    if (at && (!all.latest || at > all.latest)) all.latest = at
  }
  if (isSalaryRoleLocationPageIndexable(all.count)) entries.push({ path: `/salary/country/${countrySlug}`, lastmod: all.latest })
  const hubs = new Map<string, { count: number; latest: Date | null }>()
  for (const g of groups) {
    if (!g.citySlug || !isCuratedCity(countryCode, g.citySlug)) continue
    const hub = hubs.get(g.citySlug) ?? { count: 0, latest: null }
    hub.count += g._count._all
    const at = g._max.createdAt
    if (at && (!hub.latest || at > hub.latest)) hub.latest = at
    hubs.set(g.citySlug, hub)
  }
  for (const [citySlug, hub] of [...hubs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (isSalaryRoleLocationPageIndexable(hub.count)) entries.push({ path: `/salary/city/${citySlug}`, lastmod: hub.latest })
  }
  return entries
}

/** Runs `fn` over `items` with at most `limit` in flight, keeping result order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

const QUERY_CONCURRENCY = 6
const ROLE_CONCURRENCY = 2

/**
 * Every pSEO page in a released batch (up to `released`) that clears its job-count threshold while Phase 1 still
 * silences its sitemap family. Only those pages are counted: all four batches were up to about 1,135 count queries,
 * mostly role x skill / city combos, and the first build after a deploy outlasted Openship's 60 s gateway (504 on
 * /sitemap-batch/1.xml, 2026-11-25) when batch 1 needed about 17.
 * Every count uses the same buildWhere() input as the page, so the sitemap and the page's robots tag agree.
 * In phase 2+ the dedicated families (skills / city / level / browse) own these URLs, so nothing is listed twice.
 */
async function collectAllPseoEntries(released: number): Promise<SitemapEntry[]> {
  if (!isPseoUnlockEnabled()) return []
  const entries: SitemapEntry[] = []
  const inRelease = (path: string) => (getPseoBatch(path) ?? 0) <= released
  const skillTargets = SKILL_TARGETS.filter((skill) => inRelease(`/jobs/skills/${skill.slug}`))
  const cityTargets = CITY_TARGETS.filter((city) => inRelease(`/jobs/city/${city.slug}`))
  const listSkills = !shouldAdvertiseSitemapFamily('skills')
  const listCities = !shouldAdvertiseSitemapFamily('city')
  const listLevels = !shouldAdvertiseSitemapFamily('level')
  const listRolesAndCombos = !isPhase2OrLater()

  const unlockedSkills: string[] = []
  const unlockedCities: Array<{ slug: string; countryCode?: string }> = []

  if (listSkills || listRolesAndCombos) {
    const counts = await mapLimit(skillTargets, QUERY_CONCURRENCY, (skill) =>
      countAndLatest(buildWhere({ skillSlugs: [skill.slug], isHundredKLocal: true, page: 1, pageSize: 1 })),
    )
    skillTargets.forEach((skill, i) => {
      if (counts[i].count >= 5 && meetsPseoHubFloor(counts[i].count)) {
        if (!skill.hubOnly) unlockedSkills.push(skill.slug) // role-by-skill pages only for the original skills
        if (listSkills) entries.push({ path: `/jobs/skills/${skill.slug}`, lastmod: counts[i].latest })
      }
    })
  }

  if (listCities || listRolesAndCombos) {
    const counts = await mapLimit(cityTargets, QUERY_CONCURRENCY, (city) =>
      countAndLatest(
        buildWhere({ citySlug: city.slug, countryCode: city.countryCode, isHundredKLocal: true, page: 1, pageSize: 1 }),
      ),
    )
    cityTargets.forEach((city, i) => {
      if (isCityPageIndexable(counts[i].count) && meetsPseoHubFloor(counts[i].count)) {
        unlockedCities.push({ slug: city.slug, countryCode: city.countryCode })
        if (listCities) entries.push({ path: `/jobs/city/${city.slug}`, lastmod: counts[i].latest })
      }
    })
  }

  if (listLevels) {
    const levels = Object.keys(LEVEL_TARGETS).filter((level) => inRelease(`/jobs/level/${level}`))
    const counts = await mapLimit(levels, QUERY_CONCURRENCY, (level) =>
      countAndLatest(buildWhere({ experienceLevel: level, isHundredKLocal: true, page: 1, pageSize: 1 })),
    )
    levels.forEach((level, i) => {
      if (counts[i].count >= 5 && meetsPseoHubFloor(counts[i].count)) {
        entries.push({ path: `/jobs/level/${level}`, lastmod: counts[i].latest })
      }
    })
  }

  if (listRolesAndCombos) {
    // One grouped query gives every role's count: /jobs/<role> matches roleSlug equal to OR containing the role.
    const groups = await prisma.job.groupBy({
      by: ['roleSlug'],
      where: buildWhere({ page: 1, pageSize: 1 }),
      _count: { _all: true },
      _max: { createdAt: true },
    })
    for (const role of getTier1Slugs()) {
      if (PHASE_1_ROLE_SLUGS.has(role)) continue // already listed by collectRoleEntries
      let count = 0
      let latest: Date | null = null
      for (const g of groups) {
        if (!g.roleSlug || !g.roleSlug.includes(role)) continue
        count += g._count._all
        const at = g._max.createdAt
        if (at && (!latest || at > latest)) latest = at
      }
      if (count >= 3 && meetsPseoRoleFloor(count) && inRelease(`/jobs/${role}`)) {
        entries.push({ path: `/jobs/${role}`, lastmod: latest })
      }
    }

    // Role x skill and role x city combos for the Phase 1 roles, limited to unlocked skills / cities.
    const combos: Array<{ path: string; input: Parameters<typeof buildWhere>[0] }> = []
    for (const role of PHASE_1_ROLE_SLUGS) {
      for (const skill of unlockedSkills) {
        if (!inRelease(`/jobs/${role}/skills/${skill}`)) continue
        combos.push({
          path: `/jobs/${role}/skills/${skill}`,
          input: { roleSlugs: [role], skillSlugs: [skill], isHundredKLocal: true, page: 1, pageSize: 1 },
        })
      }
      for (const city of unlockedCities) {
        if (!inRelease(`/jobs/${role}/city/${city.slug}`)) continue
        combos.push({
          path: `/jobs/${role}/city/${city.slug}`,
          input: { roleSlugs: [role], citySlug: city.slug, isHundredKLocal: true, page: 1, pageSize: 1 },
        })
      }
    }
    const counts = await mapLimit(combos, QUERY_CONCURRENCY, (c) => countAndLatest(buildWhere(c.input)))
    combos.forEach((c, i) => {
      if (counts[i].count >= PSEO_COMBO_SITEMAP_MIN_JOBS) entries.push({ path: c.path, lastmod: counts[i].latest })
    })
  }

  return entries
}

/**
 * Hub pages built from live data, listed only when they pass the same rule their robots tag uses, so the sitemap never
 * advertises one while it is noindex: /high-paying-jobs with enough ranked roles, /jobs/no-degree with any jobs,
 * /jobs/4-day-week with at least FOUR_DAY_WEEK_MIN_JOBS_TO_INDEX jobs. A failed lookup leaves the page out.
 */
async function collectDataPageEntries(lastmod: Date | null): Promise<SitemapEntry[]> {
  const out: SitemapEntry[] = []
  // A hub that lists only some jobs changes when one of THEM is added, not when any job on the site is: its own newest job
  // dates it (the site-wide newest is the fallback when that cannot be read).
  const own = async (where: object): Promise<{ count: number; latest: Date | null }> => {
    const r = await countAndLatest(where)
    return { count: r.count, latest: r.latest ?? lastmod }
  }
  try {
    const { roles } = await loadHighPayingJobs()
    if (roles.length >= HIGH_PAYING_MIN_ROLES_TO_INDEX) out.push({ path: '/high-paying-jobs', lastmod })
  } catch {
    // left out
  }
  try {
    const noDegree = await own(buildWhere({ noDegreeRequired: true }))
    if (noDegree.count > 0) out.push({ path: '/jobs/no-degree', lastmod: noDegree.latest })
  } catch {
    // left out
  }
  try {
    const listings = await loadFourDayWeekListings()
    const fourDay = await own(buildWhere({ fourDayWeek: listings }))
    if (fourDay.count >= FOUR_DAY_WEEK_MIN_JOBS_TO_INDEX) out.push({ path: FOUR_DAY_WEEK_PATH, lastmod: fourDay.latest })
  } catch {
    // left out
  }
  return out
}

export async function collectEvergreenEntries(now: number = Date.now()): Promise<SitemapEntry[]> {
  return (await collectEvergreenEntriesWithStatus(now)).entries
}

/**
 * As collectEvergreenEntries, and whether the list is complete. An incomplete list (the database failed part-way) has
 * only the static pages: callers that cache must not keep it in place of a complete one (app/sitemap-hubs.xml/route.ts).
 */
export async function collectEvergreenEntriesWithStatus(
  now: number = Date.now(),
): Promise<{ entries: SitemapEntry[]; complete: boolean }> {
  if (cache && now - cache.at < CACHE_TTL_MS) return { entries: cache.entries, complete: true }

  const latestJob = await getLatestJobUpdate()
  const entries: SitemapEntry[] = PILLAR_PATHS.map((path) => ({ path, lastmod: latestJob }))
  for (const path of TRUST_PAGE_PATHS) entries.push({ path, lastmod: null })
  // Static research page: its lastmod is the report's own update date, so it moves only when a new edition is published.
  entries.push({ path: PAY_REPORT.path, lastmod: new Date(PAY_REPORT.updatedAt) })
  // The report's versioned method page: moves only when a method change is added to METHOD_CHANGELOG.
  entries.push({ path: METHOD_PATH, lastmod: new Date(METHOD_CHANGELOG[0].date) })
  // Older editions each have their own address and canonicalise to it. The latest edition's dated address does not belong here: it
  // canonicalises to the permanent page above, so listing it would submit one set of figures under two URLs.
  for (const e of PAY_REPORT_EDITIONS.slice(1)) entries.push({ path: editionPath(e), lastmod: new Date(e.updatedAt) })

  if (BLOG_POSTS.length > 0 && !shouldAdvertiseSitemapFamily('blog')) {
    entries.push({ path: '/blog', lastmod: getLatestBlogUpdate() })
    for (const post of BLOG_POSTS) {
      entries.push({ path: `/blog/${post.slug}`, lastmod: new Date(post.updatedAt || post.publishedAt) })
    }
  }

  let roleEntries: SitemapEntry[] = []
  let complete = latestJob !== null
  if (complete) {
    try {
      // Two roles at a time (three counts each), not all ten at once: 30 heavy counts together outran the pool and the
      // database's shared memory on 2026-11-26 (Postgres 53100 "could not resize shared memory segment"), and one
      // failed count drops every role page, salary guide and data hub from the sitemap.
      roleEntries = (await mapLimit([...PHASE_1_ROLE_SLUGS], ROLE_CONCURRENCY, collectRoleEntries)).flat()
    } catch {
      complete = false
    }
  }
  const dataPageEntries = complete ? await collectDataPageEntries(latestJob) : []
  const result = [...entries, ...roleEntries, ...dataPageEntries]

  // Only cache a complete result; a database blip must not freeze a thin sitemap for an hour.
  if (complete) cache = { at: now, entries: result }
  return { entries: result, complete }
}

// Each list is built for one released batch number: releasing a further batch rebuilds it at once.
let pseoCache: { at: number; released: number; entries: SitemapEntry[] } | null = null
let pseoRefresh: { released: number; promise: Promise<SitemapEntry[]> } | null = null

/** The last complete pSEO list, kept in SiteConfig so a restart does not start from nothing. */
export const PSEO_LIST_KEY = 'seo.pseo.entries'

async function loadStoredPseoList(): Promise<{ at: number; released: number; entries: SitemapEntry[] } | null> {
  try {
    const row = await prisma.siteConfig.findUnique({ where: { key: PSEO_LIST_KEY } })
    const v = JSON.parse(row?.value ?? 'null') as {
      at?: number
      released?: number
      entries?: Array<{ path?: unknown; lastmod?: unknown }>
    } | null
    if (!v || typeof v.at !== 'number' || typeof v.released !== 'number' || !Array.isArray(v.entries)) return null
    const entries = v.entries
      .filter((e): e is { path: string; lastmod?: unknown } => typeof e?.path === 'string')
      .map((e) => {
        const d = typeof e.lastmod === 'string' ? new Date(e.lastmod) : null
        return { path: e.path, lastmod: d && Number.isFinite(d.getTime()) ? d : null }
      })
    return { at: v.at, released: v.released, entries }
  } catch {
    return null // no row, unreadable, or the database is down: build it as before
  }
}

async function saveStoredPseoList(list: { at: number; released: number; entries: SitemapEntry[] }): Promise<void> {
  try {
    const value = JSON.stringify(list)
    await prisma.siteConfig.upsert({ where: { key: PSEO_LIST_KEY }, update: { value }, create: { key: PSEO_LIST_KEY, value } })
  } catch {
    // the in-memory copy still serves this server; the next build tries again
  }
}

// One rebuild at a time. The rebuild is ~100 count queries, and the cache starts empty on every deploy (the site
// deploys many times a day), so Googlebot arriving right after a deploy used to start several rebuilds at once and
// time out. Concurrent callers now share the one in flight.
function refreshPseoCache(now: number, released: number): Promise<SitemapEntry[]> {
  if (pseoRefresh?.released === released) return pseoRefresh.promise
  const promise = collectAllPseoEntries(released)
    .then((entries) => {
      pseoCache = { at: now, released, entries }
      void saveStoredPseoList(pseoCache)
      return entries
    })
    .finally(() => {
      if (pseoRefresh?.promise === promise) pseoRefresh = null
    })
  pseoRefresh = { released, promise }
  return promise
}

/**
 * URLs for one released pSEO batch (served at /sitemap-batch/<n>.xml). Empty when the batch is not released yet, so
 * an unreleased batch is never advertised. The full candidate list is cached for an hour and only when complete.
 * Once cached, an expired list is still served while a rebuild runs behind the request, and a failed rebuild keeps
 * the old list; only the very first build after a restart can make a request wait or fail.
 */
export async function collectPseoBatchEntries(batch: number, now: number = Date.now()): Promise<SitemapEntry[]> {
  if (!getReleasedBatchNumbers(now).includes(batch)) return []
  const released = getReleasedPseoBatch(now)
  // After a restart, the list the last build saved (for the same released batch) is served at once and rebuilt behind
  // the request. Counting only released batches (#243) keeps batch 1's first build short, but batches 2-4 bring it back
  // toward ~1,135 count queries, past the edge's 60 s limit (/sitemap-batch/1.xml answered 504 after a deploy, 2026-11-25).
  if (!pseoCache) {
    const stored = await loadStoredPseoList()
    if (stored && stored.released === released) {
      pseoCache = stored
      refreshPseoCache(now, released).catch(() => {})
    }
  }
  let entries: SitemapEntry[]
  if (!pseoCache || pseoCache.released !== released) {
    entries = await refreshPseoCache(now, released)
  } else {
    entries = pseoCache.entries
    if (now - pseoCache.at >= CACHE_TTL_MS) refreshPseoCache(now, released).catch(() => {})
  }
  return entries.filter((e) => getPseoBatch(e.path) === batch && isPseoBatchReleased(e.path, now))
}

export function __resetEvergreenSitemapCacheForTests() {
  cache = null
  pseoCache = null
  pseoRefresh = null
}
