// app/salary/country/[country]/page.tsx
// Country salary hub ("salaries in Spain"; owner's request, 2026-12-05): every live listing in the country that pays the
// local six-figure floor, all roles together, with its cities, for every country with a salary slug (salaryCountrySlug:
// the 20 with a site slug and, for the others, the English name). The page is app/salary/_components/SalaryHub.tsx.
// Released with the country's country pages (lib/seo/salaryLocationBatches.ts); `noindex` until then. A two-letter code
// ("/salary/country/es") redirects to the slug; anything else unknown is a 404.

import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { normalizeCountryCode } from '../../../../lib/location/country'
import { SITE_NAME } from '../../../../lib/seo/site'
import { salaryCountrySlug, salaryCountrySlugToCode } from '../../../../lib/seo/countrySlug'
import { SalaryHub, loadSalaryHubContext, salaryHubMetadata } from '../../_components/SalaryHub'

export const revalidate = 1800

type Params = Promise<{ country: string }>

export async function generateStaticParams(): Promise<Array<Record<string, string>>> {
  return []
}

function resolve(segment: string): { code: string; slug: string } | null {
  const raw = segment.trim().toLowerCase()
  const code = raw.length === 2 ? normalizeCountryCode(raw) : salaryCountrySlugToCode(raw)
  const slug = code ? salaryCountrySlug(code) : null
  return code && slug ? { code, slug } : null
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const found = resolve((await params).country)
  const ctx = found ? await loadSalaryHubContext(found.code, null) : null
  if (!ctx) return { title: `Not Found | ${SITE_NAME}`, robots: { index: false, follow: false } }
  return salaryHubMetadata(ctx)
}

export default async function CountrySalaryHubPage({ params }: { params: Params }) {
  const segment = (await params).country
  const found = resolve(segment)
  if (!found) notFound()
  if (segment !== found.slug) permanentRedirect(`/salary/country/${found.slug}`)
  const ctx = await loadSalaryHubContext(found.code, null)
  if (!ctx) notFound()
  return <SalaryHub ctx={ctx} />
}
