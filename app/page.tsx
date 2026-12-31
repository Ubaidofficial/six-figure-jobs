// app/page.tsx

import type { Metadata } from 'next'
import Link from '@/components/ui/Link'
import { unstable_rethrow } from 'next/navigation'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import {
  queryJobs,
  type JobWithCompany,
  HIGH_SALARY_MIN_CONFIDENCE,
} from '../lib/jobs/queryJobs'
import { SEARCH_ROLE_OPTIONS } from '../lib/roles/searchRoles'
import { TARGET_COUNTRIES } from '../lib/seo/regions'
import { buildSliceCanonicalPath } from '../lib/seo/canonical'
import { HomeFAQ } from './pageFAQ'
import { DEFAULT_TTL_MS, memoAsync } from '@/lib/cache/memo'
import { CATEGORY_LINKS } from '@/lib/constants/category-links'
import { LOCATIONS } from '@/lib/constants/homepage'
import { SALARY_TIERS, tierQueryInput, type SalaryTierId } from '@/lib/jobs/salaryTiers'
import { countryCodeToSlug, slugToCountryCode } from '@/lib/seo/countrySlug'
import { Hero } from '@/components/home/Hero'
import { HeroFilters } from '@/components/home/HeroFilters'
import { loadSalarySnapshot } from '@/lib/jobs/salarySnapshot'
import { loadSiteCounts } from '@/lib/jobs/siteCounts'
import { loadBandSamples } from '@/lib/jobs/salaryBandSamples'
import { loadNewRolesByCompany } from '@/lib/jobs/newRolesByCompany'
import { loadFreehireCatalog } from '@/lib/jobs/freehireCatalog'
import { REMOTE_REGIONS } from '@/lib/jobs/remoteRegions'
import { LiveJobFeed } from '@/components/home/LiveJobFeed'
import { JobAlertBox } from '@/components/alerts/JobAlertBox'
import { NewRolesStrip } from '@/components/home/NewRolesStrip'
import { SiteStatsStrip } from '@/components/home/SiteStatsStrip'
import { buildFeedItems, loadLatestFeed } from '@/lib/jobs/latestFeed'
import {
  FeaturedCompaniesCarousel,
  type FeaturedCompany,
} from '@/components/home/FeaturedCompaniesCarousel'
import { BrowseBySalaryTier, type SalaryTier } from '@/components/home/BrowseBySalaryTier'
import {
  ExplorePremiumRoles,
  type PremiumRoleCard,
} from '@/components/home/ExplorePremiumRoles'
import { HIGH_SALARY_THRESHOLDS } from '@/lib/currency/thresholds'
import { getThresholdLabelForCountry } from '@/lib/seo/salaryLabels'
import { getSiteUrl, SITE_NAME } from '@/lib/seo/site'
import { buildHomeDescription } from '@/lib/seo/metaText'
import { TopLocations, type TopLocationCard } from '@/components/home/TopLocations'
import { logRuntimeFallback, skipPrerenderWhileBuilding } from '@/lib/runtime/fallback'
import { loadLastRefreshedAt, loadPublicSiteStats } from '@/lib/jobs/publicStats'
import { SponsorStrip } from '@/components/sponsors/SponsorStrip'
import { loadSponsorSlots } from '@/lib/sponsors/slots'
import { getPriorityPublishedCompanyCandidates, getPublishedCompanyCandidatesPage } from '@/lib/seo/companyPublishing'
import { BrowseDirectory } from '@/components/home/BrowseDirectory'
import { TOP_COMPANY_SLUGS } from '@/lib/constants/topCompanies'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { SectionIndicator } from '@/components/home/SectionIndicator'

export const revalidate = 300 // 5min ISR — allows CDN caching unlike force-dynamic

// The brand ("six figure jobs", "6 figure jobs") and the biggest related search ("high paying jobs") in one title.
const HOME_TITLE = 'Six Figure Jobs | High-Paying $100k+ Jobs, Salary Shown'

export async function generateMetadata(): Promise<Metadata> {
  try {
    const stats = await loadPublicSiteStats()
    const description = buildHomeDescription(stats.totalJobs, stats.totalCompaniesHiring)
    const ogDescription =
      `${stats.totalJobs.toLocaleString()}+ six-figure jobs with salary shown upfront. ` +
      `Pay thresholds set per currency. $100k+ remote & on-site roles from ${stats.totalCompaniesHiring.toLocaleString()}+ companies.`

    return {
      title: HOME_TITLE,
      description,
      keywords:
        '6 figure jobs, six figure jobs, 6 figure salary jobs, six-figure jobs, high paying jobs, easy 6 figure jobs, 6 figure remote jobs, 6 figure jobs no degree, 6 figure jobs without college degree, six-figure salary jobs, best 6 figure jobs',
      alternates: {
        canonical: getSiteUrl(),
      },
      openGraph: {
        title: HOME_TITLE,
        description: ogDescription,
        url: getSiteUrl(),
        siteName: SITE_NAME,
        type: 'website',
        images: [
          {
            url: `${getSiteUrl()}/og-image.png`,
            width: 1200,
            height: 630,
            alt: 'Six Figure Jobs - Find High Paying $100k+ Positions',
          },
        ],
      },
      twitter: {
        card: 'summary_large_image',
        title: HOME_TITLE,
        description: `Find six-figure jobs with salaries. Explore ${stats.totalJobs.toLocaleString()}+ high-paying opportunities.`,
        images: [`${getSiteUrl()}/og-image.png`],
      },
      robots: {
        index: true,
        follow: true,
        googleBot: {
          index: true,
          follow: true,
          'max-video-preview': -1,
          'max-image-preview': 'large',
          'max-snippet': -1,
        },
      },
    }
  } catch {
    return {
      title: HOME_TITLE,
      description:
        'Find $100k+ jobs with published salary ranges. Premium roles from verified companies.',
      alternates: {
        canonical: getSiteUrl(),
      },
    }
  }
}

const PAGE_SIZE = 80 // newest jobs fetched for the live "Latest" list (FEED_SIZE of them, at most 2 per employer)
const SALARY_TIER_IDS: SalaryTierId[] = ['100k-plus', '200k-plus', '300k-plus', '400k-plus']

const PREMIUM_ROLE_DEFS = [
  { slug: 'software-engineer', name: 'Software Engineer', emoji: '💻' },
  { slug: 'product-manager', name: 'Product Manager', emoji: '🧭' },
  { slug: 'backend-engineer', name: 'Backend Engineer', emoji: '🖥️' },
  { slug: 'frontend-engineer', name: 'Frontend Engineer', emoji: '🎨' },
  { slug: 'devops-engineer', name: 'DevOps Engineer', emoji: '⚙️' },
  { slug: 'data-scientist', name: 'Data Scientist', emoji: '📊' },
  { slug: 'engineering-manager', name: 'Engineering Manager', emoji: '🧑‍💼' },
  { slug: 'staff-software-engineer', name: 'Staff Engineer', emoji: '🏆' },
] as const satisfies ReadonlyArray<{ slug: string; name: string; emoji: string }>

const TOP_LOCATION_DEFS = [
  { code: 'US', thresholdLabel: getThresholdLabelForCountry('US') },
  { code: 'GB', thresholdLabel: getThresholdLabelForCountry('GB') },
  { code: 'CA', thresholdLabel: getThresholdLabelForCountry('CA') },
  { code: 'DE', thresholdLabel: getThresholdLabelForCountry('DE') },
  { code: 'AU', thresholdLabel: getThresholdLabelForCountry('AU') },
  { code: 'ES', thresholdLabel: getThresholdLabelForCountry('ES') },
  { code: 'NL', thresholdLabel: getThresholdLabelForCountry('NL') },
  { code: 'IE', thresholdLabel: getThresholdLabelForCountry('IE') },
] as const satisfies ReadonlyArray<{ code: string; thresholdLabel: string }>

// Deduped, extended role list for the search dropdown
const ROLE_OPTIONS = (() => {
  const seen = new Set<string>()
  const result: typeof SEARCH_ROLE_OPTIONS = []
  for (const opt of SEARCH_ROLE_OPTIONS) {
    if (seen.has(opt.slug)) continue
    seen.add(opt.slug)
    result.push(opt)
  }
  return result
})()

function roleSlugToName(slug: string): string {
  return slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

// The same regions, labels and meaning as the /jobs sidebar and the Remote hub ("global" = can be done from anywhere).
const HERO_REMOTE_REGIONS = REMOTE_REGIONS.filter((r) => r.slug !== 'emea').map((r) => ({ value: r.slug, label: r.label }))

function HomepageSchemas({
  jobCount,
  companyCount,
}: {
  jobCount: number
  companyCount: number
}) {
  const siteUrl = getSiteUrl()

  const websiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${siteUrl}/#website`,
    name: 'Six Figure Jobs',
    alternateName: ['6FigJobs', '6 Figure Jobs', 'SixFigJobs'],
    url: siteUrl,
    description:
      'The exclusive job board for six figure jobs and high paying $100k+ positions. ' +
      'Find lucrative careers with salaries.',
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${siteUrl}/search?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  }

  const organizationSchema = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${siteUrl}/#organization`,
    name: 'Six Figure Jobs',
    legalName: 'Six Figure Jobs LLC',
    alternateName: ['6FigJobs', '6 Figure Jobs'],
    url: siteUrl,
    logo: `${siteUrl}/logo.png`,
    description: `Premium job board featuring ${jobCount.toLocaleString()}+ six figure jobs and high paying $100k+ positions from ${companyCount.toLocaleString()}+ top companies. The #1 destination for lucrative careers.`,
    foundingDate: '2025-12-05',
    sameAs: [
      'https://twitter.com/6figjobs',
      'https://linkedin.com/company/sixfigjobs',
    ],
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer service',
      email: 'hello@6figjobs.com',
      availableLanguage: 'English',
    },
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(websiteSchema) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationSchema) }}
      />
    </>
  )
}

function HomePageFallback() {
  return (
    <main className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 pb-14 pt-10">
      <HomepageSchemas jobCount={0} companyCount={0} />

      <section className="rounded-3xl border border-border bg-card p-8 shadow-2xl shadow-slate-950/40">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">
          Live data temporarily unavailable
        </p>
        <h1 className="mt-3 text-3xl font-semibold text-foreground">
          Six Figure Jobs
        </h1>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted-foreground">
          The job feed is temporarily unavailable while the production database reconnects.
          Static pages remain live, and the next scrape will continue updating data once connectivity
          is restored.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-sm">
          <Link
            href="/jobs"
            className="rounded-full bg-primary px-5 py-2 font-semibold text-primary-foreground"
          >
            Browse jobs
          </Link>
          <Link
            href="/remote"
            className="rounded-full border border-border px-5 py-2 text-foreground"
          >
            Remote jobs
          </Link>
          <Link
            href="/salary"
            className="rounded-full border border-border px-5 py-2 text-foreground"
          >
            Salary guides
          </Link>
          <Link
            href="/companies"
            className="rounded-full border border-border px-5 py-2 text-foreground"
          >
            Companies
          </Link>
        </div>
      </section>
    </main>
  )
}

function addAndClause(where: any, clause: any): any {
  return {
    ...where,
    AND: [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), clause],
  }
}

/**
 * Everything the homepage shows that comes from the database, kept 5 minutes in memory (lib/cache/memo.ts: then served
 * stale while one refresh runs; concurrent visitors share one load; a failed load is never kept). Openship builds
 * without database access, so the homepage cannot be prerendered (skipPrerenderWhileBuilding makes it a per-request
 * page) and every visit ran these queries again: 3-11 s per view on 2026-11-14.
 */
async function loadHomePageData() {
    const stats = await loadPublicSiteStats()
    const publicJobWhere = stats.publicJobWhere
    const [
      jobsData,
      priorityCompanyCandidates,
      salaryBandCounts,
      locationCounts,
      locationCityCounts,
      premiumRoleRows,
      salarySnapshot,
      siteCounts,
      bandSamples,
      newRolesCompanies,
      freehireCatalog,
    ] = await Promise.all([
      queryJobs({
        isHundredKLocal: true,
        page: 1,
        pageSize: PAGE_SIZE,
        sortBy: 'date',
        excludeInternships: true,
      }),
      getPriorityPublishedCompanyCandidates(8),
      // Each tier card counts exactly what its page lists (USD, by the top of the range), so the numbers match.
      Promise.all(
        SALARY_TIER_IDS.map(async (slug) => {
          const { total } = await queryJobs({ page: 1, pageSize: 1, ...tierQueryInput(slug) })
          return { slug, count: total }
        })
      ),
      prisma.job.groupBy({
        by: ['countryCode'],
        where: {
          ...publicJobWhere,
          countryCode: { in: TOP_LOCATION_DEFS.map((c) => c.code) },
        },
        _count: { _all: true },
      }),
      prisma.job.groupBy({
        by: ['countryCode', 'city'],
        where: {
          ...publicJobWhere,
          countryCode: { in: TOP_LOCATION_DEFS.map((c) => c.code) },
          city: { not: null },
          AND: [...(Array.isArray(publicJobWhere.AND) ? publicJobWhere.AND : publicJobWhere.AND ? [publicJobWhere.AND] : []), { city: { not: '' } }],
        },
        _count: { _all: true },
        orderBy: { _count: { countryCode: 'desc' } },
      }),
      prisma.$queryRaw<
        Array<{
          slug: string
          totalCount: bigint
          avgUsd: bigint | null
          last7: bigint
          prev7: bigint
        }>
      >((() => {
        const roleValues = PREMIUM_ROLE_DEFS.map((r) => Prisma.sql`(${r.slug})`)

        const currencyClauses = Object.entries(HIGH_SALARY_THRESHOLDS).map(
          ([currency, threshold]) =>
            Prisma.sql`("currency" = ${currency} AND ("minAnnual" >= ${threshold} OR "maxAnnual" >= ${threshold}))`,
        )

        const titleExclusions = [
          Prisma.sql`"title" ILIKE '%intern%'`,
          Prisma.sql`"title" ILIKE '%internship%'`,
          Prisma.sql`"title" ILIKE '%junior%'`,
          Prisma.sql`"title" ILIKE '% jr%'`,
          Prisma.sql`"title" ILIKE '%jr.%'`,
          Prisma.sql`"title" ILIKE '%entry%'`,
          Prisma.sql`"title" ILIKE '%entry level%'`,
          Prisma.sql`"title" ILIKE '%graduate%'`,
          Prisma.sql`"title" ILIKE '%new grad%'`,
          Prisma.sql`"title" ILIKE '%new graduate%'`,
          Prisma.sql`"title" ILIKE '%phd graduate%'`,
        ]

        return Prisma.sql`
        WITH roles("slug") AS (
          VALUES ${Prisma.join(roleValues)}
        ),
        eligible AS (
          SELECT
            "roleSlug",
            "currency",
            COALESCE("maxAnnual","minAnnual") AS "annual",
            "createdAt"
          FROM "Job"
          WHERE
            "isExpired" = false
            AND "salaryValidated" = true
            AND "salaryConfidence" >= ${HIGH_SALARY_MIN_CONFIDENCE}
            AND (${Prisma.join(currencyClauses, ' OR ')})
            AND COALESCE("maxAnnual","minAnnual") IS NOT NULL
            AND "roleSlug" IS NOT NULL
            AND NOT (${Prisma.join(titleExclusions, ' OR ')})
        ),
        matched AS (
          SELECT
            r."slug" AS "slug",
            e."currency" AS "currency",
            e."annual" AS "annual",
            e."createdAt" AS "createdAt"
          FROM roles r
          JOIN eligible e
            ON e."roleSlug" LIKE ('%' || r."slug" || '%')
        )
        SELECT
          "slug",
          COUNT(*)::bigint AS "totalCount",
          CAST(AVG(CASE WHEN "currency" = 'USD' THEN "annual" END) AS bigint) AS "avgUsd",
          SUM(CASE WHEN "createdAt" >= NOW() - interval '7 days' THEN 1 ELSE 0 END)::bigint AS "last7",
          SUM(CASE WHEN "createdAt" >= NOW() - interval '14 days' AND "createdAt" < NOW() - interval '7 days' THEN 1 ELSE 0 END)::bigint AS "prev7"
        FROM matched
        GROUP BY "slug";
      `
      })()),
      // A failure here only hides the salary card; the rest of the page still renders.
      loadSalarySnapshot(publicJobWhere).catch(() => null),
      // Jobs by country and job type, counted at most every hour; a failure only hides those rows.
      loadSiteCounts().catch(() => null),
      // A few real roles per salary band for the hero panel (the snapshot call is shared with the one above); a failure
      // only leaves the bands without example roles.
      loadSalarySnapshot(publicJobWhere)
        .then((snapshot) => (snapshot ? loadBandSamples(snapshot.bands) : null))
        .catch(() => null),
      // Companies with new roles in the last 24 hours, for the strip under the live feed; a failure hides the strip.
      loadNewRolesByCompany(publicJobWhere, stats.eligibleCompanyIds).catch(() => []),
      // freehire's catalogue size for the stats strip, read live and cached an hour; a failure only hides that line.
      loadFreehireCatalog(),
    ])

    // When the daily sync last refreshed the listings, for the stats strip; a failure only leaves that line out.
    const refreshedAt = await loadLastRefreshedAt().catch(() => null)
    // Sponsored placements set by hand in the admin Site Config; none when unset or expired.
    const sponsors = await loadSponsorSlots()

    const priorityCompanySlugs = priorityCompanyCandidates.map((candidate) => candidate.slug)

    const featuredCompaniesRaw = priorityCompanySlugs.length
      ? await prisma.company.findMany({
          where: { slug: { in: priorityCompanySlugs } },
          select: { id: true, name: true, slug: true, logoUrl: true, website: true },
        })
      : []

  const featuredCompaniesBySlug = new Map(
    featuredCompaniesRaw
      .filter((c) => typeof c.slug === 'string')
      .map((c) => [c.slug as string, c] as const),
  )

  const priorityFeaturedCompanies: FeaturedCompany[] = priorityCompanyCandidates
    .map((candidate) => {
      const company = featuredCompaniesBySlug.get(candidate.slug)
      if (!company?.slug) return null
      return {
        id: company.id,
        name: company.name,
        slug: company.slug,
        logoUrl: company.logoUrl ?? null,
        website: company.website ?? null,
        activeHighPayingJobs: candidate.liveJobs,
      }
    })
    .filter((company): company is FeaturedCompany => Boolean(company))

  // Well-known employers first (a saved list), each only while it has live $100k+ jobs. A failure only drops them.
  const topCompaniesRaw = await prisma.company
    .findMany({
      where: { slug: { in: [...TOP_COMPANY_SLUGS] } },
      select: { id: true, name: true, slug: true, logoUrl: true, website: true },
    })
    .catch(() => [])
  const topCompanyJobCounts = topCompaniesRaw.length
    ? await prisma.job
        .groupBy({
          by: ['companyId'],
          where: { ...publicJobWhere, companyId: { in: topCompaniesRaw.map((c) => c.id) } },
          _count: { _all: true },
        })
        .catch(() => [])
    : []
  const topCompanyJobsById = new Map(topCompanyJobCounts.map((g) => [g.companyId, g._count._all]))
  const topCompanyBySlug = new Map(topCompaniesRaw.map((c) => [c.slug, c]))
  const topFeaturedCompanies: FeaturedCompany[] = TOP_COMPANY_SLUGS.flatMap((slug) => {
    const company = topCompanyBySlug.get(slug)
    const jobs = company ? topCompanyJobsById.get(company.id) ?? 0 : 0
    if (!company?.slug || jobs === 0) return []
    return [
      {
        id: company.id,
        name: company.name,
        slug: company.slug,
        logoUrl: company.logoUrl ?? null,
        website: company.website ?? null,
        activeHighPayingJobs: jobs,
      },
    ]
  })

  const seenFeaturedCompanyIds = new Set<string>()
  // Only the two hand-picked lists: filling up with the companies that post the most jobs put recruitment agencies
  // ("rocket match powered by notificAI", TROVA, Orion Placement...) on the wall (seen 2026-11-08).
  const featuredCompanies: FeaturedCompany[] = [...topFeaturedCompanies, ...priorityFeaturedCompanies].filter((company) => {
    if (seenFeaturedCompanyIds.has(company.id)) return false
    seenFeaturedCompanyIds.add(company.id)
    return true
  })

  const jobs = jobsData.jobs as JobWithCompany[]
  const newestPostedAt = jobs[0]?.postedAt ?? jobs[0]?.createdAt ?? null

  // The live "Latest" list: the jobs we added most recently (lib/jobs/latestFeed.ts, the same list the browser then polls),
  // rendered here and refreshed in the browser. Falls back to the homepage's own newest jobs if that load fails.
  const latestFeed = await loadLatestFeed().catch(() => null)
  const feedItems = latestFeed?.items.length ? latestFeed.items : buildFeedItems(jobs)
  const feedAddedLastHour = latestFeed?.addedLastHour ?? null
  const salaryTiers: SalaryTier[] = salaryBandCounts.map(({ slug, count }) => ({
    slug,
    label: SALARY_TIERS[slug].rangeLabel,
    count,
  }))

  const premiumRolesBySlug = new Map(
    premiumRoleRows.map((row) => [row.slug, row]),
  )

  const premiumRoles: PremiumRoleCard[] = PREMIUM_ROLE_DEFS.map((def) => {
    const row = premiumRolesBySlug.get(def.slug)
    const totalCount = row?.totalCount != null ? Number(row.totalCount) : 0
    const avgUsd = row?.avgUsd != null ? Number(row.avgUsd) : null
    const last7 = row?.last7 != null ? Number(row.last7) : 0
    const prev7 = row?.prev7 != null ? Number(row.prev7) : 0
    const trending = prev7 > 0 && last7 / prev7 > 1.1

    return {
      slug: def.slug,
      name: def.name,
      count: totalCount,
      avgUsdAnnual: avgUsd && Number.isFinite(avgUsd) ? avgUsd : null,
      trending,
    }
  })

  const locationCountsByCode = new Map(
    locationCounts
      .map((row) => [row.countryCode, row._count._all] as const)
      .filter((x): x is readonly [string, number] => typeof x[0] === 'string'),
  )

  const topCityByCode = new Map<string, string>()
  for (const row of locationCityCounts) {
    const code = row.countryCode
    if (!code || topCityByCode.has(code)) continue
    if (typeof row.city !== 'string' || !row.city.trim()) continue
    topCityByCode.set(code, row.city.trim())
  }

  const countryCards: TopLocationCard[] = TOP_LOCATION_DEFS.map((def) => {
    const slug = countryCodeToSlug(def.code) ?? def.code.toLowerCase()
    const name = TARGET_COUNTRIES.find((c) => c.code === def.code)?.label ?? slug
    return {
      slug,
      name,
      countryCode: def.code,
      thresholdLabel: def.thresholdLabel,
      jobCount: locationCountsByCode.get(def.code) ?? 0,
      topCity: topCityByCode.get(def.code) ?? null,
    }
  })
  // Countries with no jobs are left out, and remote jobs open to every country get their own card after the US
  // (people outside the listed countries asked where those are); nine cards fill the 3-column grid.
  const worldwideCount = siteCounts?.remoteWorldwide ?? 0
  const withJobs = countryCards.filter((c) => c.jobCount > 0)
  const topLocations: TopLocationCard[] = (
    worldwideCount > 0
      ? [
          ...withJobs.slice(0, 1),
          {
            slug: 'anywhere',
            name: 'Anywhere in the world',
            countryCode: null,
            jobCount: worldwideCount,
            thresholdLabel: '$100k+',
            topCity: null,
            href: '/remote?remoteRegion=global',
            detail: 'Remote, open to every country',
          },
          ...withJobs.slice(1),
        ]
      : withJobs
  ).slice(0, 9)

  return { stats, newestPostedAt, salarySnapshot, siteCounts, bandSamples, featuredCompanies, freehireCatalog, refreshedAt, feedItems, feedAddedLastHour, newRolesCompanies, sponsors, priorityFeaturedCompanies, topLocations, salaryTiers, premiumRoles }
}

/**
 * The published (indexable) companies for the link directory at the bottom of the page: the same list, in the same
 * order, as /sitemap-company. Cached with the rest of the page data; if it cannot be read the group is left out.
 */
async function loadDirectoryCompanies(): Promise<Array<{ slug: string; name: string }>> {
  try {
    return await memoAsync('home.directory.companies', DEFAULT_TTL_MS, async () => {
      const page = await getPublishedCompanyCandidatesPage(1, 30)
      return page.map((c) => ({ slug: c.slug, name: c.name }))
    })
  } catch {
    return []
  }
}

export default async function HomePage() {
  try {
    const directoryCompanies = await loadDirectoryCompanies()
    const { stats, newestPostedAt, salarySnapshot, siteCounts, bandSamples, featuredCompanies, freehireCatalog, refreshedAt, feedItems, feedAddedLastHour, newRolesCompanies, sponsors, priorityFeaturedCompanies, topLocations, salaryTiers, premiumRoles } = await memoAsync('home.page.data', DEFAULT_TTL_MS, loadHomePageData)

    return (
    <>
      <main className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 pb-14 pt-10 lg:pt-4">
        <HomepageSchemas
          jobCount={stats.totalJobs}
          companyCount={stats.totalCompaniesHiring}
        />
        <SectionIndicator />
      <Hero
        jobCount={stats.totalJobs}
        companyCount={stats.totalCompaniesHiring}
        newThisWeek={stats.newThisWeek}
        newestPostedAtISO={newestPostedAt ? newestPostedAt.toISOString() : null}
        salarySnapshot={salarySnapshot}
        siteCounts={siteCounts}
        bandSamples={bandSamples}
      >
        <HeroFilters
          roles={ROLE_OPTIONS.map((o) => ({ value: o.slug, label: o.label }))}
          // /jobs filters on ISO codes (`country=US`); the slugs sent before were ignored there. "Remote Only" is covered
          // by the Remote group of the same list.
          locations={LOCATIONS.flatMap((l) => {
            const code = slugToCountryCode(l.code)
            return code ? [{ value: code, label: l.label }] : []
          })}
          remoteRegions={HERO_REMOTE_REGIONS}
          counts={
            siteCounts
              ? {
                  countries: Object.fromEntries(siteCounts.byCountry.map((c) => [c.code, c.count])),
                  remoteWorldwide: siteCounts.remoteWorldwide,
                  workType: siteCounts.byWorkType,
                }
              : null
          }
        />
      </Hero>

      {/* Company trust strip right under the hero (docs/DESIGN_UX_SPEC.md §10, homepage order step 2). */}
      <FeaturedCompaniesCarousel companies={featuredCompanies} />

      {/* The numbers band right after the employers (moved up from the foot of the page and made compact, 2026-11-10). */}
      <SiteStatsStrip
        jobs={stats.totalJobs}
        companies={stats.totalCompaniesHiring}
        newThisWeek={stats.newThisWeek}
        countries={siteCounts ? siteCounts.byCountry.filter((c) => c.count > 0).length : null}
        catalog={freehireCatalog}
        refreshedAt={refreshedAt}
      />

      <NewRolesStrip companies={newRolesCompanies} />

      <SponsorStrip slots={sponsors} />

      {/* The newest jobs, live (one list since 2026-11-19; it replaced a static "Latest" list and a separate live block). */}
      <LiveJobFeed initialItems={feedItems} serverNow={new Date().toISOString()} totalJobs={stats.totalJobs} addedLastHour={feedAddedLastHour} />

      {/* The alert signup right under the newest jobs, as well as in the footer and the corner popup. */}
      <JobAlertBox query={{}} title="Get new six-figure jobs by email" />

      {priorityFeaturedCompanies.length > 0 && (
        <section className="panel-hairline mb-8 p-5">
          <h2 className="text-sm font-semibold text-foreground">
            Priority company pages
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Each company hub lists that employer&apos;s current $100k+ openings. Start with
            the employers that consistently show transparent high-salary demand.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {priorityFeaturedCompanies.map((company) => (
              <Link
                key={company.id}
                href={`/company/${company.slug}`}
                className="rounded-full border border-border bg-card px-3 py-1.5 text-xs text-foreground transition-colors hover:border-foreground/40"
              >
                {company.name} ({company.activeHighPayingJobs.toLocaleString()})
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="my-12">
        <div className="mb-5">
          <SectionHeading eyebrow="Browse" light="Explore Six Figure Jobs by" strong="Role" />
        </div>
          <div className="flex flex-wrap gap-2">
            {CATEGORY_LINKS.roles.map((role) => (
              <Link
                key={role.href}
                href={role.href}
                className="group inline-flex items-center gap-1.5 max-md:min-h-11 rounded-full border border-border bg-card px-4 py-2 text-sm font-medium transition hover:-translate-y-px hover:border-primary hover:shadow-glow"
              >
                <span className="text-foreground group-hover:text-foreground">
                  {role.name}
                </span>
              </Link>
            ))}
          <Link
            href="/companies"
            className="inline-flex items-center gap-2 max-md:min-h-11 rounded-full border border-border bg-card px-4 py-2 text-sm text-muted-foreground transition-colors hover:border-foreground/40"
          >
            Explore companies →
          </Link>
          <Link
            href="/remote"
            className="inline-flex items-center gap-2 max-md:min-h-11 rounded-full border border-primary bg-primary/10 px-4 py-2 text-sm text-foreground transition-colors hover:border-primary"
          >
            Remote $100k+ roles
          </Link>
        </div>
      </section>

      <TopLocations locations={topLocations} />

      <section className="mb-10">
        <BrowseBySalaryTier tiers={salaryTiers} />
      </section>

      <ExplorePremiumRoles roles={premiumRoles} />

      <HomeFAQ />

      <section className="mt-16 border-t border-border pt-8">
        <h2 className="mb-4 text-sm font-semibold text-muted-foreground">
          Popular Six Figure Job Searches
        </h2>
        <div className="grid gap-x-8 gap-y-2 text-xs text-muted-foreground sm:grid-cols-2 md:grid-cols-4">
	          <div className="space-y-2">
	            <p className="font-medium text-foreground">By Role</p>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, roleSlugs: ['software-engineer'] })}
	              className="block hover:text-foreground"
	            >
	              Software Engineer Jobs ($100k+)
	            </Link>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, roleSlugs: ['senior-software-engineer'] })}
	              className="block hover:text-foreground"
	            >
	              Senior Engineer Jobs ($100k+)
	            </Link>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, roleSlugs: ['product-manager'] })}
	              className="block hover:text-foreground"
	            >
	              Product Manager Jobs ($100k+)
	            </Link>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, roleSlugs: ['data-engineer'] })}
	              className="block hover:text-foreground"
	            >
	              Data Engineer Jobs ($100k+)
	            </Link>
	          </div>
	          <div className="space-y-2">
	            <p className="font-medium text-foreground">By Location</p>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, countryCode: 'US' })}
	              className="block hover:text-foreground"
	            >
	              $100k+ Jobs in USA
	            </Link>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, countryCode: 'GB' })}
	              className="block hover:text-foreground"
	            >
	              £75k+/£100k+ Jobs in UK
	            </Link>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, countryCode: 'CA' })}
	              className="block hover:text-foreground"
	            >
	              $100k+/CA$ Jobs in Canada
	            </Link>
	            <Link
	              href={buildSliceCanonicalPath({ isHundredKLocal: true, remoteOnly: true })}
	              className="block hover:text-foreground"
	            >
	              Remote $100k+ Jobs
	            </Link>
	          </div>
          <div className="space-y-2">
            <p className="font-medium text-foreground">By Salary Band</p>
            <Link href="/jobs/100k-plus" className="block hover:text-foreground">
              $100k+ Jobs
            </Link>
            <Link href="/jobs/200k-plus" className="block hover:text-foreground">
              $200k+ Jobs
            </Link>
            <Link href="/jobs/300k-plus" className="block hover:text-foreground">
              $300k+ Jobs
            </Link>
            <Link href="/jobs/400k-plus" className="block hover:text-foreground">
              $400k+ Jobs
            </Link>
            <Link href="/high-paying-jobs" className="block hover:text-foreground">
              High-Paying Jobs Ranked by Pay
            </Link>
            <Link href="/jobs/no-degree" className="block hover:text-foreground">
              Six-Figure Jobs Without a Degree
            </Link>
            <Link href="/jobs/4-day-week" className="block hover:text-foreground">
              4-Day Work Week Jobs
            </Link>
          </div>
          <div className="space-y-2">
            <p className="font-medium text-foreground">Top Companies</p>
            <Link href="/company/stripe" className="block hover:text-foreground">
              Stripe Jobs
            </Link>
            <Link href="/company/anthropic" className="block hover:text-foreground">
              Anthropic Jobs
            </Link>
            <Link href="/company/airbnb" className="block hover:text-foreground">
              Airbnb Jobs
            </Link>
            <Link href="/company/mongodb" className="block hover:text-foreground">
              MongoDB Jobs
            </Link>
          </div>
        </div>
        <BrowseDirectory companies={directoryCompanies} />
      </section>
    </main>
    </>
    )
  } catch (error) {
    unstable_rethrow(error)
    logRuntimeFallback('home.page', error)
    await skipPrerenderWhileBuilding()
    return <HomePageFallback />
  }
}
