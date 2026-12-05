// lib/salary/locationGuide.ts
//
// The numbers behind /salary/[role]/[country]/[city?], from the SAME filter as the job list on that page (buildWhere with
// the country's currency and local pay floor), so the figures and the listings agree. Each job counts once, at the
// midpoint of its pay range, in the page's one currency. These are the listings we publish (the local six-figure floor
// and up), so they describe the top of the market, not the average for the role; the page says so.
// Pure summary first (testable without a database), then the cached loader.

import { memoAsync, stableKey } from '../cache/memo'
import { prisma } from '../prisma'
import { buildWhere } from '../jobs/queryJobs'
import { looksLikeIdName } from '../companies/repairCompanyName'
import { summarizeByLevel, type LevelSalary } from '../jobs/listingSalaryStats'
import { percentile, salaryMidpoint } from '../jobs/salarySnapshot'

/** Fewest listings a median may rest on here. Below it the page shows the listings but no figures. */
export const MIN_LOCATION_LISTINGS = 5
const MIN_GROUP_LISTINGS = 2
const MAX_ROWS = 8

export type LocationRow = {
  minAnnual: bigint | number | null
  maxAnnual: bigint | number | null
  experienceLevel: string | null
  city: string | null
  citySlug: string | null
  companyName: string | null
  companySlug: string | null
  updatedAt: Date
}

export type GroupSalary = { name: string; slug: string; count: number; median: number }

export type LocationSalaryGuide = {
  currency: string
  /** Listings with a usable pay figure. */
  count: number
  /** Null below MIN_LOCATION_LISTINGS. */
  figures: { median: number; p25: number; p75: number; lowest: number; highest: number } | null
  levels: LevelSalary[] | null
  /** Cities with at least 2 listings (country pages; a city page has one). */
  cities: GroupSalary[]
  companies: GroupSalary[]
  asOf: Date | null
  /** Each listing's midpoint, ascending (for the "all posted pay" figures, lib/salary/payObservations.ts). */
  values: number[]
}

const num = (v: bigint | number | null): number | null => (v == null ? null : Number(v))

/** Median per group (city, company, role) of at least 2 listings, most listings first, at most `limit` rows. */
export function groupMedians(
  entries: Array<{ name: string | null; slug: string | null; value: number }>,
  limit: number = MAX_ROWS,
): GroupSalary[] {
  const groups = new Map<string, { name: string; slug: string; values: number[] }>()
  for (const e of entries) {
    if (!e.name || !e.slug || looksLikeIdName(e.name) || looksLikeIdName(e.slug)) continue // never publish an ATS id
    const g = groups.get(e.slug) ?? { name: e.name, slug: e.slug, values: [] }
    g.values.push(e.value)
    groups.set(e.slug, g)
  }
  return [...groups.values()]
    .filter((g) => g.values.length >= MIN_GROUP_LISTINGS)
    .map((g) => ({ name: g.name, slug: g.slug, count: g.values.length, median: percentile([...g.values].sort((a, b) => a - b), 0.5) }))
    .sort((a, b) => b.count - a.count || b.median - a.median || a.name.localeCompare(b.name))
    .slice(0, limit)
}

/** Pure: listings (all in `currency`) to the guide. */
export function summarizeLocationGuide(rows: LocationRow[], currency: string): LocationSalaryGuide {
  const priced = rows.flatMap((r) => {
    const mid = salaryMidpoint(r.minAnnual, r.maxAnnual)
    return mid === null || mid <= 0 ? [] : [{ r, mid }]
  })
  const sorted = priced.map((p) => p.mid).sort((a, b) => a - b)
  const figures =
    sorted.length >= MIN_LOCATION_LISTINGS
      ? {
          median: percentile(sorted, 0.5),
          p25: percentile(sorted, 0.25),
          p75: percentile(sorted, 0.75),
          lowest: Math.min(...priced.map((p) => num(p.r.minAnnual) ?? p.mid)),
          highest: Math.max(...priced.map((p) => num(p.r.maxAnnual) ?? p.mid)),
        }
      : null
  return {
    currency,
    count: priced.length,
    figures,
    levels: figures ? summarizeByLevel(priced.map((p) => ({ level: p.r.experienceLevel, value: p.mid }))) : null,
    cities: groupMedians(priced.map((p) => ({ name: p.r.city, slug: p.r.citySlug, value: p.mid }))),
    companies: groupMedians(priced.map((p) => ({ name: p.r.companyName, slug: p.r.companySlug, value: p.mid }))),
    asOf: rows.reduce<Date | null>((latest, r) => (!latest || r.updatedAt > latest ? r.updatedAt : latest), null),
    values: sorted,
  }
}

/** The filter of the page's job list: the country's currency and, for the default band, its local pay floor. */
export function locationGuideQuery(roleSlug: string, countryCode: string, citySlug: string | null, minAnnual: number) {
  return { roleSlugs: [roleSlug], countryCode, citySlug: citySlug ?? undefined, minAnnual, isHundredKLocal: true }
}

export function loadLocationSalaryGuide(
  roleSlug: string,
  countryCode: string,
  citySlug: string | null,
  minAnnual: number,
  currency: string,
): Promise<LocationSalaryGuide> {
  return memoAsync(stableKey('location-salary-guide', roleSlug, countryCode, citySlug, minAnnual), 10 * 60 * 1000, async () => {
    const jobs = await prisma.job.findMany({
      where: buildWhere({ ...locationGuideQuery(roleSlug, countryCode, citySlug, minAnnual), page: 1, pageSize: 1 }),
      select: {
        minAnnual: true,
        maxAnnual: true,
        experienceLevel: true,
        city: true,
        citySlug: true,
        updatedAt: true,
        companyRef: { select: { name: true, slug: true } },
      },
      take: 5000,
    })
    return summarizeLocationGuide(
      jobs.map((j) => ({ ...j, companyName: j.companyRef?.name ?? null, companySlug: j.companyRef?.slug ?? null })),
      currency,
    )
  })
}
