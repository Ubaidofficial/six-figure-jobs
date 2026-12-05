// app/salary/_components/SalaryHub.tsx
// The salary hubs of a place, all roles together: /salary/city/<city> ("salaries in Madrid") and, from 2026-12-05,
// /salary/country/<country> ("salaries in Spain"). Figures from lib/salary/cityHub.ts (listings at the local six-figure
// floor) and, once there are enough postings, the "all posted pay" figures of lib/salary/payObservations.ts. Released with
// the country's city pages (a city hub) or its country pages (a country hub), lib/seo/salaryLocationBatches.ts, and
// indexable from 5 listings, like those pages.

import type { Metadata } from 'next'
import Link from '@/components/ui/Link'
import JobList from '../../components/JobList'
import { DataTable } from '@/components/salary/RoleSalaryGuide'
import { PageHero, PageSection, PageStatGrid } from '@/components/seo/PageChrome'
import { queryJobsCached, type JobWithCompany } from '../../../lib/jobs/queryJobs'
import { countryName } from '../../../lib/location/country'
import { inferCurrencyFromCountryCode } from '../../../lib/normalizers/salary'
import { buildCityHubAnswer, buildCityHubFaq, buildCityHubMetaDescription, cityHubQuery, loadCitySalaryHub } from '../../../lib/salary/cityHub'
import { describeAllPay, loadBelowFloorPay, summarizeAllPay, OBSERVATION_WINDOW_DAYS } from '../../../lib/salary/payObservations'
import { formatGuideDate, formatPay, levelLabel } from '../../../lib/salary/roleGuideContent'
import { countryCodeToSlug, salaryCountrySlug } from '../../../lib/seo/countrySlug'
import { isSalaryRoleLocationPageIndexable } from '../../../lib/seo/indexabilityGates'
import { isPhaseIndexable } from '../../../lib/seo/indexingPhase'
import { fitTitle, flagged, titleDateTag } from '../../../lib/seo/metaText'
import { isCuratedCity } from '../../../lib/seo/salaryLocationBatches'
import { SITE_NAME, defaultOgImages, getSiteUrl } from '../../../lib/seo/site'
import { formatSalaryBandLabel } from '../../../lib/utils/salaryLabels'

const SITE_URL = getSiteUrl()
const PAGE_SIZE = 20

export type SalaryHubContext = NonNullable<Awaited<ReturnType<typeof loadSalaryHubContext>>>

/** A city hub (citySlug and its label) or a country hub (citySlug null). Null for a country without a salary slug. */
export async function loadSalaryHubContext(countryCode: string, city: { slug: string; label: string } | null) {
  const countrySlug = salaryCountrySlug(countryCode)
  if (!countrySlug) return null
  const countryLabel = countryName(countryCode) ?? countryCode
  const currency = inferCurrencyFromCountryCode(countryCode) ?? 'USD'
  const citySlug = city?.slug ?? null
  const [hub, belowFloor] = await Promise.all([
    loadCitySalaryHub(citySlug, countryCode, currency),
    loadBelowFloorPay({ countryCode, citySlug, currency }),
  ])
  const countryPath = `/salary/country/${countrySlug}`
  return {
    citySlug,
    countryCode,
    countrySlug,
    countryLabel,
    /** The place's own name: "Madrid", or "Spain" on a country hub. */
    name: city?.label ?? countryLabel,
    place: city ? `${city.label}, ${countryLabel}` : countryLabel,
    path: city ? `/salary/city/${city.slug}` : countryPath,
    countryPath,
    currency,
    bandLabel: formatSalaryBandLabel(100_000, countryCode),
    hub,
    allPay: summarizeAllPay(hub.guide.values, belowFloor),
  }
}

const k = (amount: number, currency: string) => formatPay(amount, currency).replace(/,000$/, 'k')

export function salaryHubMetadata(ctx: SalaryHubContext): Metadata {
  const { name, countryCode, bandLabel, hub, allPay, path, currency: c } = ctx
  const f = hub.guide.figures
  const where = flagged(name, countryCode)
  const median = f ? `${k(f.median, c)} Median` : null
  // "Salaries in 🇪🇸 Madrid by Role: €93k Median (€80k+ jobs)": the search ("salaries in <city>") and the answer first.
  // With the "all posted pay" figures, the average leads ("average salary <place>").
  const title = fitTitle([
    ...(allPay
      ? [
          `Average Salary in ${where}: ${k(allPay.mean, c)}, by Role ${titleDateTag()}`,
          `Average Salary in ${where}: ${k(allPay.mean, c)}, by Role`,
          `Average Salary in ${where}: ${k(allPay.mean, c)}`,
        ]
      : []),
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
  const description = allPay
    ? `Average salary in ${name}: ${formatPay(allPay.mean, c)} across ${allPay.count.toLocaleString('en-US')} job postings with stated pay; ${bandLabel} jobs by role, level and company.`
    : buildCityHubMetaDescription({ city: name, place: ctx.place, bandLabel, hub })
  const canonical = `${SITE_URL}${path}`
  const allowIndex =
    isSalaryRoleLocationPageIndexable(hub.guide.count) &&
    isPhaseIndexable({
      countryCode,
      citySlug: ctx.citySlug,
      pathname: path,
      pageType: ctx.citySlug ? 'salary-city' : 'salary-country',
    })
  return {
    title,
    description,
    alternates: { canonical },
    robots: allowIndex ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: { images: defaultOgImages(), title, description, url: canonical, siteName: SITE_NAME, type: 'website' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export async function SalaryHub({ ctx }: { ctx: SalaryHubContext }) {
  const { name, citySlug, countryCode, countryLabel, place, path, bandLabel, currency: c, hub, allPay } = ctx
  const { guide, roles } = hub
  const f = guide.figures
  const floor = bandLabel.replace(/\+/g, '') // "€80k+" -> "below €80k"

  // The same filter as the figures (cityHubQuery), so the list and the numbers agree.
  const jobsResult = await queryJobsCached('salary-city-list', { ...cityHubQuery(citySlug, countryCode), page: 1, pageSize: PAGE_SIZE })

  const args = { city: name, place, bandLabel, hub, allPay }
  const answer = buildCityHubAnswer(args)
  const faq = buildCityHubFaq(args)
  const rolePath = (roleSlug: string) => `/salary/${roleSlug}/${ctx.countrySlug}${citySlug ? `/${citySlug}` : ''}`
  const jobsSlug = countryCodeToSlug(countryCode)
  const jobsPath = citySlug ? `/jobs/city/${citySlug}` : jobsSlug ? `/jobs/location/${jobsSlug}` : null
  // A country hub's city table links to the city hubs (curated cities only; the others have none).
  const cities = citySlug ? [] : guide.cities

  const breadcrumbs = [
    { name: 'Home', path: '/' },
    { name: 'Salaries', path: '/salary' },
    { name: `Salaries in ${countryLabel}`, path: ctx.countryPath },
    ...(citySlug ? [{ name: `Salaries in ${name}`, path }] : []),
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
            {allPay
              ? `${describeAllPay({ subject: 'job postings', place: `in ${name}`, bandLabel, figures: allPay, currency: c })} The figures below cover the jobs we list, which pay ${bandLabel} or more.`
              : `These are listings paying ${bandLabel} or more, so they show the top of the market in ${name}, not the average salary there.`}
            {guide.asOf ? ` Latest listing update: ${formatGuideDate(guide.asOf)}.` : ''}
          </>
        }
      >
        <PageStatGrid
          items={[
            ...(allPay
              ? [{ label: 'Average salary, all posted pay', value: `${formatPay(allPay.mean, c)}/yr`, hint: `${allPay.count.toLocaleString('en-US')} postings with stated pay, ${c}.` }]
              : []),
            { label: `Median salary, ${bandLabel} jobs`, value: f ? `${formatPay(f.median, c)}/yr` : 'Not enough data yet', hint: `Midpoint of each listing's range, ${c}.` },
            { label: 'Middle half', value: f ? `${formatPay(f.p25, c)}–${formatPay(f.p75, c)}` : 'Not enough data yet', hint: '25th to 75th percentile.' },
            { label: 'Live listings', value: guide.count.toLocaleString('en-US'), hint: `Paying ${bandLabel}, with published pay.` },
            ...(allPay ? [] : [{ label: 'Roles with 2+ listings', value: roles.length.toLocaleString('en-US') }]),
          ]}
        />
      </PageHero>

      {allPay ? (
        <PageSection
          title={`Average salary in ${name}`}
          description={`Every job posting in ${place} with stated yearly pay in ${c} that we saw in the last ${OBSERVATION_WINDOW_DAYS} days: the ${bandLabel} jobs we list and the postings below ${floor}, which we do not list. Each counts once, at the midpoint of its range.`}
        >
          <DataTable
            caption={`Annual pay across all job postings with stated pay in ${place}, ${c}`}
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

      {roles.length > 0 ? (
        <PageSection
          title={`Salaries in ${name} by role`}
          description={`Roles with at least 2 live ${bandLabel} listings in ${name}, in ${c}, most listings first. Each role links to its own salary page for ${name}.`}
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

      {cities.length > 0 ? (
        <PageSection
          title={`Salaries in ${name} by city`}
          description={`Cities with at least 2 live ${bandLabel} listings, in ${c}, most listings first.`}
        >
          <DataTable
            caption={`Median annual pay by city in ${name}, ${c}, ${bandLabel} listings`}
            head={['City', 'Listings', 'Median pay']}
            rows={cities.map((city) => [
              isCuratedCity(countryCode, city.slug) ? (
                <Link key={city.slug} href={`/salary/city/${city.slug}`} className="text-primary hover:underline">
                  {city.name}
                </Link>
              ) : (
                city.name
              ),
              city.count.toLocaleString('en-US'),
              formatPay(city.median, c),
            ])}
          />
        </PageSection>
      ) : null}

      {f ? (
        <PageSection
          title={`What do ${bandLabel} jobs in ${name} pay?`}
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
        <PageSection title={`Salaries in ${name} by experience level`} description={`Median pay by level in ${c}. Levels with fewer than 5 listings are left out.`}>
          <DataTable
            caption={`Median annual pay by experience level in ${place}, ${c}`}
            head={['Level', 'Listings', 'Median pay']}
            rows={guide.levels.map((l) => [levelLabel(l.level), l.count.toLocaleString('en-US'), formatPay(l.median, c)])}
          />
        </PageSection>
      ) : null}

      {guide.companies.length > 0 ? (
        <PageSection title={`Companies paying ${bandLabel} in ${name}`} description="Companies with at least 2 live listings, ordered by number of listings.">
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

      <PageSection title={`${bandLabel} job openings in ${name}`}>
        {jobsResult.jobs.length > 0 ? (
          <>
            <JobList jobs={jobsResult.jobs as JobWithCompany[]} />
            {jobsPath ? (
              <p className="mt-4 text-sm">
                <Link href={jobsPath} className="text-primary hover:underline">
                  All six-figure jobs in {name}
                </Link>
              </p>
            ) : null}
          </>
        ) : (
          <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
            No live {bandLabel} jobs in {name} right now. This page updates when new ones are published.
          </p>
        )}
      </PageSection>

      <PageSection title={`Frequently asked questions about salaries in ${name}`}>
        <div className="space-y-5">
          {faq.map((item) => (
            <div key={item.q}>
              <h3 className="text-base font-medium text-foreground">{item.q}</h3>
              <p className="mt-1 max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{item.a}</p>
            </div>
          ))}
        </div>
      </PageSection>

      <PageSection title={`How these ${name} salary figures are built`}>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Every figure comes from the pay range an employer published in a job posting tagged for {place}, paid in {c}. The
          listing figures use the live listings we publish, which pay at least {bandLabel} a year; the average uses every
          posting with stated yearly pay seen in the last {OBSERVATION_WINDOW_DAYS} days, including those below {floor},
          and appears once there are at least 10 postings, 3 of them below {floor}. Interns, junior, part-time and
          contract roles are not counted. Each posting counts once, at the midpoint of its range. A median needs at least 5
          listings, and a role, city or company needs 2 to get a row. Roles are as the listings name them, so one role can
          appear under a senior or staff title too. We do not use surveys or modelled estimates.
        </p>
      </PageSection>
    </main>
  )
}
