// app/salary/city/[city]/page.tsx
// City salary hub ("salaries in Madrid"): every live listing in a curated city that pays the local six-figure floor, all
// roles together. The page is app/salary/_components/SalaryHub.tsx (shared with the country hubs); only curated cities
// (CITY_TARGETS) have one, and an unknown slug is a 404.

import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { SITE_NAME } from '../../../../lib/seo/site'
import { CITY_TARGETS } from '../../../../lib/seo/pseoTargets'
import { SalaryHub, loadSalaryHubContext, salaryHubMetadata } from '../../_components/SalaryHub'

export const revalidate = 1800

type Params = Promise<{ city: string }>

// As /jobs/city/[city]: an empty list builds nothing at deploy time but lets each page be cached on its first request and
// refreshed every `revalidate` seconds; without it the route renders on every request. Unknown slugs still 404.
export async function generateStaticParams(): Promise<Array<Record<string, string>>> {
  return []
}

async function loadContext(slug: string) {
  const target = CITY_TARGETS.find((c) => c.slug === slug.toLowerCase())
  if (!target?.countryCode) return null
  return loadSalaryHubContext(target.countryCode, { slug: target.slug, label: target.label })
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const ctx = await loadContext((await params).city)
  if (!ctx) return { title: `Not Found | ${SITE_NAME}`, robots: { index: false, follow: false } }
  return salaryHubMetadata(ctx)
}

export default async function CitySalaryHubPage({ params }: { params: Params }) {
  const ctx = await loadContext((await params).city)
  if (!ctx) notFound()
  return <SalaryHub ctx={ctx} />
}
