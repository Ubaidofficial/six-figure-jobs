// app/salary/city/[city]/page.tsx
// City salary hub ("salaries in Madrid"): every live listing in a curated city that pays the local six-figure floor, all
// roles together, with a table of roles linking to each role's city page. Built in lib/salary/cityHub.ts. Released with
// the country's city pages (lib/seo/salaryLocationBatches.ts) and indexable from 5 listings, like those pages.

import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Link from '@/components/ui/Link'
import JobList from '../../../components/JobList'
import { DataTable } from '@/components/salary/RoleSalaryGuide'
import { PageHero, PageSection, PageStatGrid } from '@/components/seo/PageChrome'
import { queryJobsCached, type JobWithCompany } from '../../../../lib/jobs/queryJobs'
import { countryName } from '../../../../lib/location/country'
import { inferCurrencyFromCountryCode } from '../../../../lib/normalizers/salary'
import { buildCityHubAnswer, buildCityHubFaq, buildCityHubMetaDescription, cityHubQuery, loadCitySalaryHub } from '../../../../lib/salary/cityHub'
import { formatGuideDate, formatPay, levelLabel } from '../../../../lib/salary/roleGuideContent'
import { countryCodeToSlug } from '../../../../lib/seo/countrySlug'
import { isSalaryRoleLocationPageIndexable } from '../../../../lib/seo/indexabilityGates'
import { isPhaseIndexable } from '../../../../lib/seo/indexingPhase'
import { fitTitle, flagged, titleDateTag } from '../../../../lib/seo/metaText'
import { CITY_TARGETS } from '../../../../lib/seo/pseoTargets'
import { SITE_NAME, defaultOgImages, getSiteUrl } from '../../../../lib/seo/site'
import { formatSalaryBandLabel } from '../../../../lib/utils/salaryLabels'

export const revalidate = 1800

const SITE_URL = getSiteUrl()
const PAGE_SIZE = 20

type Params = Promise<{ city: string }>

// As /jobs/city/[city]: an empty list builds nothing at deploy time but lets each page be cached on its first request and
// refreshed every `revalidate` seconds; without it the route renders on every request. Unknown slugs still 404.
export async function generateStaticParams(): Promise<Array<Record<string, string>>> {
  return []
}

async function loadContext(slug: string) {
  const target = CITY_TARGETS.find((c) => c.slug === slug.toLowerCase())
  if (!target?.countryCode) return null
  const countryCode = target.countryCode
  const countryLabel = countryName(countryCode) ?? countryCode
  const currency = inferCurrencyFromCountryCode(countryCode) ?? 'USD'
  const hub = await loadCitySalaryHub(target.slug, countryCode, currency)
  return {
    citySlug: target.slug,
    city: target.label,
    countryCode,
    countryLabel,
    // Role city pages use the country's URL slug, or its code where it has none (as app/salary/[role]/[...loc]).
    countrySegment: countryCodeToSlug(countryCode) ?? countryCode.toLowerCase(),
    place: `${target.label}, ${countryLabel}`,
    path: `/salary/city/${target.slug}`,
    currency,
    bandLabel: formatSalaryBandLabel(100_000, countryCode),
    hub,
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await loadContext((await params).city)
  if (!ctx) return { title: `Not Found | ${SITE_NAME}`, robots: { index: false, follow: false } }
  const { city, countryCode, bandLabel, hub, path } = ctx
  const f = hub.guide.figures
  const where = flagged(city, countryCode)
  const median = f ? `${formatPay(f.median, ctx.currency).replace(/,000$/, 'k')} Median` : null
  // "Salaries in 🇪🇸 Madrid by Role: €93k Median (€80k+ jobs)": the search ("salaries in <city>") and the answer first.
  const title = fitTitle([
    ...(median
      ? [
          `Salaries in ${where} by Role: ${median} (${bandLabel} jobs) ${titleDateTag()}`,
          `Salaries in ${where} by Role: ${median} (${bandLabel} jobs)`,
          `Salaries in ${where}: ${median} (${bandLabel} jobs)`,
        ]
      : []),
    `Salaries in ${where} by Role (${bandLabel} jobs) ${titleDateTag()}`,
    `Salaries in ${where} (${bandLabel} jobs)`,
  ])
  const description = buildCityHubMetaDescription({ city, place: ctx.place, bandLabel, hub })
  const canonical = `${SITE_URL}${path}`
  const allowIndex =
    isSalaryRoleLocationPageIndexable(hub.guide.count) &&
    isPhaseIndexable({ countryCode, citySlug: ctx.citySlug, pathname: path, pageType: 'salary-city' })
  return {
    title,
    description,
    alternates: { canonical },
    robots: allowIndex ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: { images: defaultOgImages(), title, description, url: canonical, siteName: SITE_NAME, type: 'website' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export default async function CitySalaryHubPage({ params }: { params: Params }) {
  const ctx = await loadContext((await params).city)
  if (!ctx) notFound()
  const { city, citySlug, countryCode, countryLabel, place, path, bandLabel, currency: c, hub } = ctx
  const { guide, roles } = hub
  const f = guide.figures

  // The same filter as the figures (cityHubQuery), so the list and the numbers agree.
  const jobsResult = await queryJobsCached('salary-city-list', { ...cityHubQuery(citySlug, countryCode), page: 1, pageSize: PAGE_SIZE })

  const args = { city, place, bandLabel, hub }
  const answer = buildCityHubAnswer(args)
  const faq = buildCityHubFaq(args)
  const rolePath = (roleSlug: string) => `/salary/${roleSlug}/${ctx.countrySegment}/${citySlug}`

  const breadcrumbs = [
    { name: 'Home', path: '/' },
    { name: 'Salaries', path: '/salary' },
    { name: `Salaries in ${city}`, path },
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
  ]

  return (
    <main className="mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 pb-12 pt-8">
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
        title={`Salaries in ${place}`}
        description={answer}
        helper={
          <>
            These are listings paying {bandLabel} or more, so they show the top of the market in {city}, not the average
            salary there.{guide.asOf ? ` Latest listing update: ${formatGuideDate(guide.asOf)}.` : ''}
          </>
        }
      >
        <PageStatGrid
          items={[
            { label: 'Median salary', value: f ? `${formatPay(f.median, c)}/yr` : 'Not enough data yet', hint: `Midpoint of each listing's range, ${c}.` },
            { label: 'Middle half', value: f ? `${formatPay(f.p25, c)}–${formatPay(f.p75, c)}` : 'Not enough data yet', hint: '25th to 75th percentile.' },
            { label: 'Live listings', value: guide.count.toLocaleString('en-US'), hint: `Paying ${bandLabel}, with published pay.` },
            { label: 'Roles with 2+ listings', value: roles.length.toLocaleString('en-US') },
          ]}
        />
      </PageHero>

      {roles.length > 0 ? (
        <PageSection
          title={`Salaries in ${city} by role`}
          description={`Roles with at least 2 live ${bandLabel} listings in ${city}, in ${c}, most listings first. Each role links to its own salary page for ${city}.`}
        >
          <DataTable
            caption={`Median annual pay by role in ${place}, ${c}, ${bandLabel} listings`}
            head={['Role', 'Listings', 'Median pay']}
            rows={roles.map((r) => [
              <Link key={r.slug} href={rolePath(r.slug)} className="text-primary hover:underline">
                {r.name}
              </Link>,
              r.count.toLocaleString('en-US'),
              formatPay(r.median, c),
            ])}
          />
        </PageSection>
      ) : null}

      {f ? (
        <PageSection
          title={`What do jobs in ${city} pay?`}
          description={`Annual pay in ${c} across ${guide.count.toLocaleString('en-US')} live ${bandLabel} listings, all roles. Each listing counts once, at the midpoint of its pay range.`}
        >
          <DataTable
            caption={`Annual pay in ${place}, ${c}, ${bandLabel} listings`}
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
        <PageSection title={`Salaries in ${city} by experience level`} description={`Median pay by level in ${c}. Levels with fewer than 5 listings are left out.`}>
          <DataTable
            caption={`Median annual pay by experience level in ${place}, ${c}`}
            head={['Level', 'Listings', 'Median pay']}
            rows={guide.levels.map((l) => [levelLabel(l.level), l.count.toLocaleString('en-US'), formatPay(l.median, c)])}
          />
        </PageSection>
      ) : null}

      {guide.companies.length > 0 ? (
        <PageSection title={`Companies paying ${bandLabel} in ${city}`} description="Companies with at least 2 live listings, ordered by number of listings.">
          <DataTable
            caption={`Companies with the most ${bandLabel} listings in ${place}`}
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

      <PageSection title={`${bandLabel} job openings in ${city}`}>
        {jobsResult.jobs.length > 0 ? (
          <>
            <JobList jobs={jobsResult.jobs as JobWithCompany[]} />
            <p className="mt-4 text-sm">
              <Link href={`/jobs/city/${citySlug}`} className="text-primary hover:underline">
                All six-figure jobs in {city}
              </Link>
            </p>
          </>
        ) : (
          <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
            No live {bandLabel} jobs in {city} right now. This page updates when new ones are published.
          </p>
        )}
      </PageSection>

      <PageSection title={`Frequently asked questions about salaries in ${city}`}>
        <div className="space-y-5">
          {faq.map((item) => (
            <div key={item.q}>
              <h3 className="text-base font-medium text-foreground">{item.q}</h3>
              <p className="mt-1 max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{item.a}</p>
            </div>
          ))}
        </div>
      </PageSection>

      <PageSection title={`How these ${city} salary figures are built`}>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Every figure comes from the pay range an employer published in a live job listing tagged for {city}, {countryLabel},
          paid in {c} and at least {bandLabel} a year. Each listing counts once, at the midpoint of its range, and the median is
          the middle value, not an average. A median needs at least 5 listings, and a role or company needs 2 to get a row. Roles
          are as the listings name them, so one role can appear under a senior or staff title too. Listings are refreshed daily
          and removed when they close. We do not use surveys or modelled estimates.
        </p>
      </PageSection>
    </main>
  )
}
