// lib/salary/cityHub.ts
//
// The numbers and words behind /salary/city/<city> ("salaries in Madrid") and /salary/country/<country> ("salaries in
// Spain", 2026-12-05, citySlug null): every live listing in the city (or country) that pays the
// local six-figure floor, all roles together, from the same filter as the role pages for that city (buildWhere with the
// country's currency and local floor), so the hub and /salary/<role>/<country>/<city> count the same listings. Like those
// pages, it describes the top of the market, not the average, and says so. Owner's request, 2026-12-05: "now do the city
// hub pages like tech salaries in madrid". The site has no "tech" classification (its roles run from engineering to
// sales, legal and finance), so the page names the roles it has rather than calling them tech.
// Pure summary and text first (testable without a database), then the cached loader.

import { memoAsync, stableKey } from '../cache/memo'
import { prisma } from '../prisma'
import { buildWhere } from '../jobs/queryJobs'
import { isCanonicalSlug } from '../roles/canonicalSlugs'
import { slugToLabel } from '../roles/slugMatcher'
import { isSalaryLocationRole } from '../seo/salaryLocationBatches'
import { MIN_LOCATION_LISTINGS, groupMedians, summarizeLocationGuide, type GroupSalary, type LocationRow, type LocationSalaryGuide } from './locationGuide'
import { salaryMidpoint } from '../jobs/salarySnapshot'
import { OBSERVATION_WINDOW_DAYS, describeAllPay, type AllPayFigures } from './payObservations'
import { formatPay, levelLabel } from './roleGuideContent'

const MAX_ROLE_ROWS = 20

export type CityHubRow = LocationRow & { roleSlug: string | null }

export type CitySalaryHub = {
  guide: LocationSalaryGuide
  /** Roles with at least 2 listings, most listings first. Only canonical roles; never the catch-all "other". */
  roles: GroupSalary[]
}

/** The filter of the hub: the city (none for a country hub), its country's currency and local pay floor, every role. */
export function cityHubQuery(citySlug: string | null, countryCode: string) {
  return { citySlug: citySlug ?? undefined, countryCode, minAnnual: 100_000, isHundredKLocal: true }
}

/** Pure: the city's listings (all in `currency`) to the hub. */
export function summarizeCityHub(rows: CityHubRow[], currency: string): CitySalaryHub {
  const guide = summarizeLocationGuide(rows, currency)
  const roles = groupMedians(
    rows.flatMap((r) => {
      const value = salaryMidpoint(r.minAnnual, r.maxAnnual)
      if (value === null || value <= 0 || !r.roleSlug || !isCanonicalSlug(r.roleSlug) || !isSalaryLocationRole(r.roleSlug)) return []
      return [{ name: slugToLabel(r.roleSlug), slug: r.roleSlug, value }]
    }),
    MAX_ROLE_ROWS,
  )
  return { guide, roles }
}

/** allPay: the "all posted pay" figures (lib/salary/payObservations.ts), when there are enough postings. */
type TextArgs = { city: string; place: string; bandLabel: string; hub: CitySalaryHub; allPay?: AllPayFigures | null }

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** The first thing the page says: the answer, then the roles behind it. */
export function buildCityHubAnswer({ city, place, bandLabel, hub }: TextArgs): string {
  const { guide, roles } = hub
  const f = guide.figures
  const c = guide.currency
  if (!f) {
    return guide.count > 0
      ? `We have ${plural(guide.count, `live ${bandLabel} listing`)} in ${place} right now, fewer than the ${MIN_LOCATION_LISTINGS} a median needs, so this page shows the listings but no salary figures yet.`
      : `We have no live ${bandLabel} listings in ${place} right now, so this page shows no salary figures yet.`
  }
  const top = roles.slice(0, 3).map((r) => r.name)
  const most = top.length ? ` The most listed roles are ${top.length > 1 ? `${top.slice(0, -1).join(', ')} and ${top[top.length - 1]}` : top[0]}.` : ''
  return `Jobs in ${city} that pay ${bandLabel} list a median of ${formatPay(f.median, c)} a year; the middle half pay ${formatPay(f.p25, c)} to ${formatPay(f.p75, c)} (${plural(guide.count, 'live listing')}).${most}`
}

export function buildCityHubMetaDescription({ city, bandLabel, hub }: TextArgs): string {
  const { guide, roles } = hub
  const f = guide.figures
  if (!f) return `Salaries in ${city} from live ${bandLabel} job listings: pay ranges employers publish, by role, and the open jobs. Updated daily.`
  const names = roles.slice(0, 3).map((r) => r.name).join(', ')
  return `Salaries in ${city}: ${formatPay(f.median, guide.currency)} median from ${plural(guide.count, 'live listing')} paying ${bandLabel}.${names ? ` By role (${names}), level and company.` : ' By level and company.'}`
}

export function buildCityHubFaq({ city, place, bandLabel, hub, allPay }: TextArgs): Array<{ q: string; a: string }> {
  const { guide, roles } = hub
  const f = guide.figures
  const c = guide.currency
  const faq: Array<{ q: string; a: string }> = []

  faq.push({
    q: `What do jobs in ${city} pay?`,
    a: f
      ? `In our ${bandLabel} listings for ${place}, the median is ${formatPay(f.median, c)} a year and the middle half pay ${formatPay(f.p25, c)} to ${formatPay(f.p75, c)}. That is ${plural(guide.count, 'listing')}, each counted once at the midpoint of the pay range its employer published.`
      : buildCityHubAnswer({ city, place, bandLabel, hub }),
  })

  faq.push({
    q: `Is this the average salary in ${city}?`,
    a: allPay
      ? `The figures above are from the jobs we list, which pay ${bandLabel} or more: the top of the market. ${describeAllPay({ subject: 'job postings', place: `in ${city}`, bandLabel, figures: allPay, currency: c })} Only postings that state their pay are counted, so it is an estimate of the market, not of every salary in ${city}.`
      : `No. We only list jobs that pay ${bandLabel} or more, so these figures describe the best-paid roles in ${city}, not the average salary there, which is lower. Use them to see which roles and employers pay at the top of the market.`,
  })

  if (roles.length >= 2) {
    const [first, second] = [...roles].sort((a, b) => b.median - a.median)
    faq.push({
      q: `Which roles pay the most in ${city}?`,
      a: `Among roles with at least 2 listings, ${first.name} has the highest median at ${formatPay(first.median, c)} (${plural(first.count, 'listing')}), then ${second.name} at ${formatPay(second.median, c)} (${plural(second.count, 'listing')}).`,
    })
  }

  if (f && guide.levels && guide.levels.length >= 2) {
    const top = guide.levels.reduce((a, b) => (b.median > a.median ? b : a))
    const bottom = guide.levels.reduce((a, b) => (b.median < a.median ? b : a))
    faq.push({
      q: `How does pay in ${city} change with experience?`,
      a: `${levelLabel(top.level)} roles have the highest median, ${formatPay(top.median, c)} (${plural(top.count, 'listing')}), against ${formatPay(bottom.median, c)} for ${levelLabel(bottom.level).toLowerCase()} roles (${plural(bottom.count, 'listing')}).`,
    })
  }

  if (guide.companies.length > 0) {
    const names = guide.companies.slice(0, 3).map((co) => co.name)
    faq.push({
      q: `Which companies pay ${bandLabel} in ${city}?`,
      a: `The companies with the most live ${bandLabel} listings in ${city} are ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}.`,
    })
  }

  faq.push({
    q: 'Where do these figures come from?',
    a: `From the pay ranges employers publish in live job listings tagged for ${place}, in ${c}${allPay ? `; the average also counts the postings below ${bandLabel.replace(/\+/g, '')} seen in the last ${OBSERVATION_WINDOW_DAYS} days, which we do not list` : ''}. No surveys or estimates. Listings are refreshed daily and removed when they close.`,
  })

  return faq
}

export function loadCitySalaryHub(citySlug: string | null, countryCode: string, currency: string): Promise<CitySalaryHub> {
  return memoAsync(stableKey('city-salary-hub', citySlug, countryCode), 10 * 60 * 1000, async () => {
    const jobs = await prisma.job.findMany({
      where: buildWhere({ ...cityHubQuery(citySlug, countryCode), page: 1, pageSize: 1 }),
      select: {
        roleSlug: true,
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
    return summarizeCityHub(
      jobs.map((j) => ({ ...j, companyName: j.companyRef?.name ?? null, companySlug: j.companyRef?.slug ?? null })),
      currency,
    )
  })
}
