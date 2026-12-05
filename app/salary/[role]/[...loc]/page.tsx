// app/salary/[role]/[...loc]/page.tsx
// Programmatic salary guides by role + country + optional city, band-aware.

import type { Metadata } from 'next'
import Link from '@/components/ui/Link'
import { notFound, permanentRedirect } from 'next/navigation'
import { queryJobsCached, type JobWithCompany } from '../../../../lib/jobs/queryJobs'
import JobList from '../../../components/JobList'
import { formatSalaryBandLabel } from '../../../../lib/utils/salaryLabels'
import type { Job } from '@prisma/client'
import { SITE_NAME, getSiteUrl, defaultOgImages } from '../../../../lib/seo/site'
import { fitTitle, flagged, titleDateTag } from '../../../../lib/seo/metaText'
import { buildItemListJsonLd } from '../../../../lib/seo/itemListJsonLd'
import { salaryCountrySlug, salaryCountrySlugToCode } from '../../../../lib/seo/countrySlug'
import { isCanonicalSlug } from '../../../../lib/roles/canonicalSlugs'
import { findBestMatchingRole, slugToLabel } from '../../../../lib/roles/slugMatcher'
import { isSalaryRoleLocationPageIndexable } from '../../../../lib/seo/indexabilityGates'
import { isPhaseIndexable } from '../../../../lib/seo/indexingPhase'
import { isCuratedCity } from '../../../../lib/seo/salaryLocationBatches'
import { inferCurrencyFromCountryCode } from '../../../../lib/normalizers/salary'
import { countryName, normalizeCountryCode } from '../../../../lib/location/country'
import { loadLocationSalaryGuide, locationGuideQuery, type LocationSalaryGuide } from '../../../../lib/salary/locationGuide'
import { buildLocationAnswer, buildLocationFaq, buildLocationMetaDescription, withArticle } from '../../../../lib/salary/locationGuideContent'
import { OBSERVATION_WINDOW_DAYS, describeAllPay, loadBelowFloorPay, summarizeAllPay, type AllPayFigures } from '../../../../lib/salary/payObservations'
import { formatGuideDate, formatPay, levelLabel } from '../../../../lib/salary/roleGuideContent'
import { DataTable } from '@/components/salary/RoleSalaryGuide'
import { PageHero, PageSection, PageStatGrid } from '@/components/seo/PageChrome'

export const revalidate = 1800

const SITE_URL = getSiteUrl()

const PAGE_SIZE = 40

type SearchParams = Record<string, string | string[] | undefined>

const BAND_MAP: Record<string, number> = {
  '100k-plus': 100_000,
  '200k-plus': 200_000,
  '300k-plus': 300_000,
  '400k-plus': 400_000,
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

async function resolveSearchParams(
  input?: Promise<SearchParams>,
): Promise<SearchParams> {
  return (await input) || {}
}

function parsePage(searchParams?: SearchParams): number {
  const raw = (searchParams?.page ?? '1') as string
  const n = Number(raw || '1') || 1
  return Math.max(1, n)
}



function buildPageHref(
  basePath: string,
  searchParams: SearchParams | undefined,
  page: number,
): string {
  const params = new URLSearchParams()

  if (searchParams) {
    for (const [key, value] of Object.entries(searchParams)) {
      if (key === 'page') continue
      if (Array.isArray(value)) {
        for (const v of value) {
          if (v != null) params.append(key, v)
        }
      } else if (value != null) {
        params.set(key, value)
      }
    }
  }

  params.set('page', String(page))
  const query = params.toString()
  return query ? `${basePath}?${query}` : basePath
}


function normalizeLocationSegments(loc: string[]): {
  countryCode: string
  countrySlug: string
  citySlug: string | null
  canonicalSegments: string[]
} | null {
  if (!Array.isArray(loc) || loc.length === 0 || loc.length > 2) return null

  const rawCountry = String(loc[0] ?? '')
    .trim()
    .toLowerCase()
  if (!rawCountry) return null

  // A code ("es", "in") or a salary slug ("spain", "india"); the code redirects to the slug (salaryCountrySlug), so every
  // country with listings has its page by name (2026-12-05). A code must be a real ISO code: "zz" used to render a
  // noindex "Salary in ZZ" page with 200, not a 404.
  const countryCode =
    rawCountry.length === 2
      ? normalizeCountryCode(rawCountry)
      : salaryCountrySlugToCode(rawCountry)
  if (!countryCode) return null

  const countrySlug = salaryCountrySlug(countryCode) ?? rawCountry

  const rawCity = loc[1]
    ? String(loc[1]).trim().toLowerCase()
    : null
  if (rawCity && !/^[a-z0-9-]{2,80}$/.test(rawCity)) return null

  const canonicalSegments = rawCity
    ? [countrySlug, rawCity]
    : [countrySlug]

  return {
    countryCode,
    countrySlug,
    citySlug: rawCity,
    canonicalSegments,
  }
}

function buildBandHref(
  basePath: string,
  sp: SearchParams | undefined,
  bandSlug: string,
): string {
  const params = new URLSearchParams()
  if (sp) {
    for (const [key, val] of Object.entries(sp)) {
      if (key === 'page') continue
      if (key === 'band') continue
      if (Array.isArray(val)) {
        val.forEach((v) => v != null && params.append(key, v))
      } else if (val != null) {
        params.set(key, val)
      }
    }
  }
  params.set('band', bandSlug)
  const qs = params.toString()
  return qs ? `${basePath}?${qs}` : basePath
}

function resolveCanonicalRoleOrRedirect(rawRole: string): string {
  const normalized = String(rawRole || '').trim().toLowerCase()
  if (!normalized) permanentRedirect('/salary/software-engineer')
  if (isCanonicalSlug(normalized)) return normalized

  const matched = findBestMatchingRole(normalized)
  if (matched) permanentRedirect(`/salary/${matched}`)

  permanentRedirect('/salary/software-engineer')
}

/* -------------------------------------------------------------------------- */
/* Shared context (metadata and page read the same cached guide)              */
/* -------------------------------------------------------------------------- */

type LocationContext = {
  roleSlug: string
  roleName: string
  countryCode: string
  countrySlug: string
  countryLabel: string
  citySlug: string | null
  /** "Madrid, Spain" or "Spain". */
  place: string
  basePath: string
  canonicalSegments: string[]
  bandSlug: string | undefined
  minAnnual: number
  bandLabel: string
  currency: string
  guide: LocationSalaryGuide
  /** The country page's guide (its cities), for the links between a country and its cities. */
  countryGuide: LocationSalaryGuide
  /** "All posted pay" figures (lib/salary/payObservations.ts); default band only, null until there are enough postings. */
  allPay: AllPayFigures | null
}

async function loadContext(
  role: string,
  normalizedLoc: NonNullable<ReturnType<typeof normalizeLocationSegments>>,
  sp: SearchParams,
): Promise<LocationContext> {
  const roleSlug = resolveCanonicalRoleOrRedirect(role)
  const roleName = slugToLabel(roleSlug)
  const { countryCode, countrySlug, citySlug, canonicalSegments } = normalizedLoc
  const countryLabel = countryName(countryCode) ?? countryCode
  const bandSlug = typeof sp.band === 'string' && BAND_MAP[sp.band] ? sp.band : undefined
  const minAnnual = bandSlug ? BAND_MAP[bandSlug] : 100_000
  const currency = inferCurrencyFromCountryCode(countryCode) ?? 'USD'
  const [guide, countryGuide, belowFloor] = await Promise.all([
    loadLocationSalaryGuide(roleSlug, countryCode, citySlug, minAnnual, currency),
    citySlug ? loadLocationSalaryGuide(roleSlug, countryCode, null, minAnnual, currency) : null,
    bandSlug ? [] : loadBelowFloorPay({ roleSlug, countryCode, citySlug, currency }),
  ])
  const cityLabel = citySlug
    ? ((countryGuide ?? guide).cities.find((c) => c.slug === citySlug)?.name ?? slugToLabel(citySlug))
    : null
  return {
    roleSlug,
    roleName,
    countryCode,
    countrySlug,
    countryLabel,
    citySlug,
    place: cityLabel ? `${cityLabel}, ${countryLabel}` : countryLabel,
    basePath: `/salary/${roleSlug}/${canonicalSegments.join('/')}`,
    canonicalSegments,
    bandSlug,
    minAnnual,
    bandLabel: formatSalaryBandLabel(minAnnual, countryCode),
    currency,
    guide,
    countryGuide: countryGuide ?? guide,
    allPay: bandSlug ? null : summarizeAllPay(guide.values, belowFloor),
  }
}

/* -------------------------------------------------------------------------- */
/* Metadata                                                                   */
/* -------------------------------------------------------------------------- */

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ role: string; loc?: string[] }>
  searchParams?: Promise<SearchParams>
}): Promise<Metadata> {
  const { role, loc = [] } = await params
  const normalizedLoc = normalizeLocationSegments(loc)
  if (!normalizedLoc) {
    return {
      title: `Not Found | ${SITE_NAME}`,
      robots: { index: false, follow: false },
    }
  }

  const sp = searchParams ? await resolveSearchParams(searchParams) : {}
  const ctx = await loadContext(role, normalizedLoc, sp)
  const { roleName, place, bandLabel, guide } = ctx

  // "SEO Manager Salary in 🇪🇸 Spain: €95k Median (€80k+ jobs)": the search ("<role> salary in <place>") and the answer first.
  const flaggedPlace = flagged(place, ctx.countryCode)
  const median = guide.figures ? `${formatPay(guide.figures.median, ctx.currency).replace(/,000$/, 'k')} Median` : null
  // With the "all posted pay" figures, the average leads ("average <role> salary <place>").
  const average = ctx.allPay ? formatPay(ctx.allPay.mean, ctx.currency).replace(/,000$/, 'k') : null
  const title = fitTitle([
    ...(average
      ? [
          `Average ${roleName} Salary in ${flaggedPlace}: ${average} ${titleDateTag()}`,
          `Average ${roleName} Salary in ${flaggedPlace}: ${average}`,
        ]
      : []),
    ...(median
      ? [
          `${roleName} Salary in ${flaggedPlace}: ${median} (${bandLabel} jobs) ${titleDateTag()}`,
          `${roleName} Salary in ${flaggedPlace}: ${median} (${bandLabel} jobs)`,
          `${roleName} Salary in ${flaggedPlace}: ${median}`,
        ]
      : []),
    `${roleName} Salary in ${flaggedPlace} (${bandLabel}) ${titleDateTag()} | ${SITE_NAME}`,
    `${roleName} Salary in ${flaggedPlace} (${bandLabel}) ${titleDateTag()}`,
    `${roleName} Salary in ${flaggedPlace} (${bandLabel})`,
    `${roleName} Salary in ${flaggedPlace}`,
  ])
  // The band is a view of the same page, as on /salary/[role]: one canonical per role and place.
  const canonical = `${SITE_URL}${ctx.basePath}`
  const description = ctx.allPay
    ? `Average ${roleName} salary in ${place}: ${formatPay(ctx.allPay.mean, ctx.currency)} across ${ctx.allPay.count.toLocaleString('en-US')} postings with stated pay; ${bandLabel} jobs by level, city and company.`
    : buildLocationMetaDescription({ roleName, place, bandLabel, guide })

  const allowIndex =
    !ctx.bandSlug &&
    isSalaryRoleLocationPageIndexable(guide.count) &&
    isPhaseIndexable({
      roleSlug: ctx.roleSlug,
      countryCode: ctx.countryCode,
      citySlug: ctx.citySlug,
      pathname: ctx.basePath,
      pageType: 'salary-location',
    })

  return {
    title,
    description,
    alternates: { canonical },
    robots: allowIndex ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: {
      images: defaultOgImages(),
      title,
      description,
      url: canonical,
      siteName: SITE_NAME,
      type: 'website',
    },
    twitter: { card: 'summary_large_image', title, description },
  }
}

/* -------------------------------------------------------------------------- */
/* Page                                                                       */
/* -------------------------------------------------------------------------- */

type PageProps = {
  params: Promise<{ role: string; loc?: string[] }>
  searchParams?: Promise<SearchParams>
}

export default async function SalaryRoleLocationPage(props: PageProps) {
  const { role, loc = [] } = await props.params
  const normalizedLoc = normalizeLocationSegments(loc)
  if (!normalizedLoc) notFound()

  const sp = await resolveSearchParams(props.searchParams)
  const ctx = await loadContext(role, normalizedLoc, sp)
  const { roleSlug, roleName, countryCode, citySlug, place, basePath, bandLabel, currency: c, guide, minAnnual } = ctx
  const page = parsePage(sp)

  const incomingPath = `/salary/${roleSlug}/${loc.join('/')}`
  if (incomingPath !== basePath) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(sp)) {
      if (Array.isArray(value)) value.forEach((v) => v != null && params.append(key, v))
      else if (value != null) params.set(key, value)
    }
    const qs = params.toString()
    permanentRedirect(qs ? `${basePath}?${qs}` : basePath)
  }

  // The same filter as the figures (locationGuideQuery), so the list and the numbers agree.
  const jobsResult = await queryJobsCached('salary-loc-list', {
    ...locationGuideQuery(roleSlug, countryCode, citySlug, minAnnual),
    page,
    pageSize: PAGE_SIZE,
  })

  const f = guide.figures
  const allPay = ctx.allPay
  const floor = bandLabel.replace(/\+/g, '') // "€80k+" -> "below €80k"
  const args = { roleName, place, bandLabel, guide, allPay }
  const answer = buildLocationAnswer(args)
  const faq = buildLocationFaq(args)
  const countryPath = `/salary/${roleSlug}/${ctx.countrySlug}`
  const otherCities = ctx.countryGuide.cities.filter((city) => city.slug !== citySlug)

  const breadcrumbs = [
    { name: 'Home', path: '/' },
    { name: 'Salaries', path: '/salary' },
    { name: `${roleName} salary`, path: `/salary/${roleSlug}` },
    { name: ctx.countryLabel, path: countryPath },
    ...(citySlug ? [{ name: place.split(',')[0], path: basePath }] : []),
  ]

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbs.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: `${SITE_URL}${b.path === '/' ? '' : b.path}` })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faq.map((item) => ({ '@type': 'Question', name: item.q, acceptedAnswer: { '@type': 'Answer', text: item.a } })),
    },
    ...(f
      ? [
          {
            '@context': 'https://schema.org',
            '@type': 'Occupation',
            name: roleName,
            description: `${roleName} pay in ${place} from live job listings paying ${bandLabel}.`,
            occupationLocation: [
              citySlug
                ? { '@type': 'City', name: place.split(',')[0], containedInPlace: { '@type': 'Country', name: ctx.countryLabel } }
                : { '@type': 'Country', name: ctx.countryLabel },
            ],
            estimatedSalary: {
              '@type': 'MonetaryAmountDistribution',
              name: 'base',
              currency: c,
              duration: 'P1Y',
              percentile25: Math.round(f.p25),
              median: Math.round(f.median),
              percentile75: Math.round(f.p75),
            },
            ...(guide.asOf ? { mainEntityOfPage: { '@type': 'WebPage', '@id': `${SITE_URL}${basePath}`, dateModified: guide.asOf.toISOString() } } : {}),
          },
        ]
      : []),
  ]

  return (
    <main className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 pb-12 pt-8">
      <StructuredData jobs={jobsResult.jobs} roleName={roleName} locationLabel={place} />
      {jsonLd.map((data, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />
      ))}

      <nav aria-label="Breadcrumb" className="mb-6 text-xs text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-1">
          {breadcrumbs.map((b, i) => (
            <li key={b.path} className="flex items-center gap-1">
              {i > 0 ? <span className="px-1">/</span> : null}
              {i === breadcrumbs.length - 1 ? (
                <span aria-current="page" className="text-foreground">{b.name}</span>
              ) : (
                <Link href={b.path} className="hover:text-foreground hover:underline">{b.name}</Link>
              )}
            </li>
          ))}
        </ol>
      </nav>

      <PageHero
        eyebrow={`Salary guide · ${bandLabel} jobs`}
        title={`${roleName} salary in ${place}`}
        description={answer}
        helper={
          <>
            {allPay
              ? `${describeAllPay({ subject: `${roleName} postings`, place: `in ${place}`, bandLabel, figures: allPay, currency: c })} The figures below cover the jobs we list, which pay ${bandLabel} or more.`
              : `These are listings paying ${bandLabel} or more, so they show the top of the ${roleName} market in ${place}, not the average.`}
            {guide.asOf ? ` Latest listing update: ${formatGuideDate(guide.asOf)}.` : ''}
          </>
        }
      >
        <PageStatGrid
          items={[
            ...(allPay
              ? [{ label: 'Average salary, all posted pay', value: `${formatPay(allPay.mean, c)}/yr`, hint: `${allPay.count.toLocaleString('en-US')} postings with stated pay, ${c}.` }]
              : []),
            { label: allPay ? `Median salary, ${bandLabel} jobs` : 'Median salary', value: f ? `${formatPay(f.median, c)}/yr` : 'Not enough data yet', hint: `Midpoint of each listing's range, ${c}.` },
            { label: 'Middle half', value: f ? `${formatPay(f.p25, c)}–${formatPay(f.p75, c)}` : 'Not enough data yet', hint: '25th to 75th percentile.' },
            { label: 'Live listings', value: guide.count.toLocaleString('en-US'), hint: `Paying ${bandLabel}, with published pay.` },
            ...(allPay ? [] : [{ label: 'Salary band', value: bandLabel }]),
          ]}
        />
      </PageHero>

      <PageSection title="Salary bands">
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {Object.keys(BAND_MAP).map((slug) => (
            <Link
              key={slug}
              href={slug === '100k-plus' ? basePath : buildBandHref(basePath, sp, slug)}
              className={`inline-flex items-center rounded-full border px-3 py-1.5 ${
                ctx.bandSlug === slug || (!ctx.bandSlug && slug === '100k-plus')
                  ? 'border-primary bg-primary/15 text-primary'
                  : 'border-border bg-card hover:border-foreground/40'
              }`}
            >
              {formatSalaryBandLabel(BAND_MAP[slug], countryCode)}
            </Link>
          ))}
        </div>
      </PageSection>

      {allPay ? (
        <PageSection
          title={`Average ${roleName} salary in ${place}`}
          description={`Every ${roleName} posting in ${place} with stated yearly pay in ${c} that we saw in the last ${OBSERVATION_WINDOW_DAYS} days: the ${bandLabel} jobs we list and the postings below ${floor}, which we do not list. Each counts once, at the midpoint of its range.`}
        >
          <DataTable
            caption={`${roleName} annual pay across all postings with stated pay in ${place}, ${c}`}
            head={['Measure', `Annual pay (${c})`]}
            rows={[
              ['Average (mean)', formatPay(allPay.mean, c)],
              ['25th percentile', formatPay(allPay.p25, c)],
              ['Median', formatPay(allPay.median, c)],
              ['75th percentile', formatPay(allPay.p75, c)],
              ['Postings counted', allPay.count.toLocaleString('en-US')],
              [`Of them, below ${floor}`, allPay.below.toLocaleString('en-US')],
            ]}
          />
        </PageSection>
      ) : null}

      {f ? (
        <PageSection
          title={`How much does ${withArticle(roleName)} make in ${place}?`}
          description={`Annual pay in ${c} across ${guide.count.toLocaleString('en-US')} live ${bandLabel} listings. Each listing counts once, at the midpoint of its pay range. A range counts when its top reaches ${bandLabel}, so the lowest figure can sit below it.`}
        >
          <DataTable
            caption={`${roleName} annual pay in ${place}, ${c}, ${bandLabel} listings`}
            head={['Measure', `Annual pay (${c})`]}
            rows={[
              ['25th percentile', formatPay(f.p25, c)],
              ['Median', formatPay(f.median, c)],
              ['75th percentile', formatPay(f.p75, c)],
              ['Lowest pay in a listed range', formatPay(f.lowest, c)],
              ['Highest pay in a listed range', formatPay(f.highest, c)],
              ['Listings counted', guide.count.toLocaleString('en-US')],
            ]}
          />
        </PageSection>
      ) : null}

      {guide.levels ? (
        <PageSection
          title={`${roleName} salary in ${place} by experience level`}
          description={`Median pay by level in ${c}. Levels with fewer than 5 listings are left out.`}
        >
          <DataTable
            caption={`${roleName} median annual pay by experience level in ${place}, ${c}`}
            head={['Level', 'Listings', 'Median pay']}
            rows={guide.levels.map((l) => [levelLabel(l.level), l.count.toLocaleString('en-US'), formatPay(l.median, c)])}
          />
        </PageSection>
      ) : null}

      {!citySlug && guide.cities.length > 0 ? (
        <PageSection
          title={`${roleName} salary by city in ${ctx.countryLabel}`}
          description={`Cities with at least 2 live ${bandLabel} listings, in ${c}.`}
        >
          <DataTable
            caption={`${roleName} median annual pay by city in ${ctx.countryLabel}, ${c}`}
            head={['City', 'Listings', 'Median pay']}
            rows={guide.cities.map((city) => [
              <Link key={city.slug} href={`${countryPath}/${city.slug}`} className="text-primary hover:underline">
                {city.name}
              </Link>,
              city.count.toLocaleString('en-US'),
              formatPay(city.median, c),
            ])}
          />
        </PageSection>
      ) : null}

      {guide.companies.length > 0 ? (
        <PageSection
          title={`Companies paying ${roleName}s ${bandLabel} in ${place}`}
          description={`Companies with at least 2 live listings, ordered by number of listings.`}
        >
          <DataTable
            caption={`Companies with the most ${roleName} listings in ${place}`}
            head={['Company', 'Open listings', 'Median pay']}
            rows={guide.companies.map((co) => [
              <Link key={co.slug} href={`/company/${co.slug}`} className="text-primary hover:underline">
                {co.name}
              </Link>,
              co.count.toLocaleString('en-US'),
              formatPay(co.median, c),
            ])}
          />
        </PageSection>
      ) : null}

      <PageSection title={`${roleName} job openings in ${place}`}>
        {jobsResult.jobs.length > 0 ? (
          <JobList jobs={jobsResult.jobs as JobWithCompany[]} />
        ) : (
          <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
            No live {bandLabel} {roleName} jobs in {place} right now. This page updates when new ones are published.
          </p>
        )}
        {jobsResult.totalPages > 1 && (
          <nav className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Page {page} of {jobsResult.totalPages}
            </span>
            <div className="space-x-2">
              {page > 1 && (
                <Link href={buildPageHref(basePath, sp, page - 1)} className="rounded-full border border-border px-3 py-1 hover:border-foreground/40">
                  Previous
                </Link>
              )}
              {page < jobsResult.totalPages && (
                <Link href={buildPageHref(basePath, sp, page + 1)} className="rounded-full border border-border px-3 py-1 hover:border-foreground/40">
                  Next
                </Link>
              )}
            </div>
          </nav>
        )}
      </PageSection>

      <PageSection title={`Frequently asked questions about ${roleName} salary in ${place}`}>
        <div className="space-y-5">
          {faq.map((item) => (
            <div key={item.q}>
              <h3 className="text-base font-medium text-foreground">{item.q}</h3>
              <p className="mt-1 max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{item.a}</p>
            </div>
          ))}
        </div>
      </PageSection>

      <PageSection title="Related salary guides">
        <ul className="flex flex-wrap gap-2 text-sm">
          <li>
            <Link href={`/salary/${roleSlug}`} className="inline-flex rounded-full border border-border px-3 py-1.5 hover:border-foreground/40">
              {roleName} salary, all countries
            </Link>
          </li>
          {citySlug ? (
            <li>
              <Link href={countryPath} className="inline-flex rounded-full border border-border px-3 py-1.5 hover:border-foreground/40">
                {roleName} salary in {ctx.countryLabel}
              </Link>
            </li>
          ) : null}
          {otherCities.map((city) => (
            <li key={city.slug}>
              <Link href={`${countryPath}/${city.slug}`} className="inline-flex rounded-full border border-border px-3 py-1.5 hover:border-foreground/40">
                {roleName} salary in {city.name}
              </Link>
            </li>
          ))}
          {/* The city salary hubs (all roles) of this page's city, or of the country's listed cities. */}
          <li>
            <Link href={`/salary/country/${ctx.countrySlug}`} className="inline-flex rounded-full border border-border px-3 py-1.5 hover:border-foreground/40">
              Salaries in {ctx.countryLabel}, all roles
            </Link>
          </li>
          {(citySlug ? [{ slug: citySlug, name: place.split(',')[0] }] : guide.cities)
            .filter((city) => isCuratedCity(countryCode, city.slug))
            .map((city) => (
              <li key={`hub-${city.slug}`}>
                <Link href={`/salary/city/${city.slug}`} className="inline-flex rounded-full border border-border px-3 py-1.5 hover:border-foreground/40">
                  Salaries in {city.name}, all roles
                </Link>
              </li>
            ))}
        </ul>
      </PageSection>

      <PageSection title={`How this ${roleName} salary guide is built`}>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Every figure comes from the pay range an employer published in a live job listing tagged for {place}, paid in {c}{' '}
          and at least {bandLabel} a year; remote and hybrid roles tagged for this market are included. Each listing counts
          once, at the midpoint of its range, and the median is the middle value, not an average. A median needs at least 5
          listings. Listings are refreshed daily and removed when they close, so the figures move with the market. The average
          (all posted pay) also counts the postings below {floor} that we saw in the last {OBSERVATION_WINDOW_DAYS} days,
          which we do not list, and appears once there are at least 10 postings, 3 of them below {floor}. We do not use
          surveys or modelled estimates.
        </p>
      </PageSection>
    </main>
  )
}

function StructuredData({
  jobs,
  roleName,
  locationLabel,
}: {
  jobs: (JobWithCompany | Job)[]
  roleName: string
  locationLabel: string | null
}) {
  if (!jobs.length) return null
  const jsonLd = buildItemListJsonLd({
    name: 'High-paying jobs on Six Figure Jobs',
    jobs: jobs.slice(0, 10),
    page: 1,
    pageSize: 10,
  })

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
    />
  )
}
