// scripts/auditSalaryLocationPages.ts
//
// READ-ONLY. How many /salary/<role>/<country> and /salary/<role>/<country>/<city> pages each country would have that
// clear the 5-listing gate, counted exactly as the sitemap counts them (salaryLocationPagesForCountry), to size the
// release batches (owner's request, 2026-12-05). Countries are those with live listings, most listings first.
// Only reads (groupBy and count queries); nothing here writes.
//
//   npx tsx scripts/auditSalaryLocationPages.ts [--top=100]
import { appendFileSync } from 'node:fs'

import { countryName } from '../lib/location/country'
import { salaryCountrySlug } from '../lib/seo/countrySlug'
import { getSalaryLocationBatch, isCuratedCity } from '../lib/seo/salaryLocationBatches'
import { OBSERVATION_WINDOW_DAYS } from '../lib/salary/payObservations'

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const top = Number(process.argv.find((a) => a.startsWith('--top='))?.slice(6) ?? 100)
  const { prisma } = await import('../lib/prisma')
  const { buildWhere } = await import('../lib/jobs/queryJobs')
  const { salaryLocationPagesForCountry } = await import('../lib/seo/evergreenSitemap')
  const out: string[] = ['## Salary pages by country that clear the 5-listing gate (read-only)', '']
  try {
    const byCountry = await prisma.job.groupBy({
      by: ['countryCode'],
      where: buildWhere({ page: 1, pageSize: 1 }),
      _count: { _all: true },
    })
    // Postings below the floor kept for the "all posted pay" figures (lib/salary/payObservations.ts), per country.
    const observed = new Map<string, number>()
    try {
      const since = new Date(Date.now() - OBSERVATION_WINDOW_DAYS * 24 * 60 * 60 * 1000)
      for (const g of await prisma.payObservation.groupBy({ by: ['countryCode'], where: { lastSeenAt: { gte: since } }, _count: { _all: true } })) {
        if (g.countryCode) observed.set(g.countryCode, g._count._all)
      }
    } catch (error) {
      out.push(`PayObservation not readable (migration not applied?): ${(error as Error).message.split('\n')[0]}`, '')
    }
    const countries = byCountry
      .filter((c): c is typeof c & { countryCode: string } => !!c.countryCode)
      .sort((a, b) => b._count._all - a._count._all)
      .slice(0, top)
    out.push(`| # | Country | Live jobs | Slug | Listings at local floor | Country pages (batch) | Country hub | City pages | Curated city pages (batch) | City hubs | Below-floor postings (${OBSERVATION_WINDOW_DAYS} d) | Top cities (pages) |`)
    out.push('|---|---|---|---|---|---|---|---|---|---|---|---|')
    let totalCountry = 0
    let totalCity = 0
    let totalCurated = 0
    let totalHubs = 0
    let totalCountryHubs = 0
    for (const [i, c] of countries.entries()) {
      const code = c.countryCode.toUpperCase()
      const slug = salaryCountrySlug(code)
      const pages = await salaryLocationPagesForCountry(code, slug ?? code.toLowerCase())
      const hubs = pages.filter((p) => p.path.startsWith('/salary/city/'))
      const countryHub = pages.some((p) => p.path.startsWith('/salary/country/'))
      const countryPages = pages.filter((p) => p.path.split('/').length === 4 && !/^\/salary\/(city|country)\//.test(p.path))
      const cityPages = pages.filter((p) => p.path.split('/').length === 5)
      const curated = cityPages.filter((p) => isCuratedCity(code, p.path.split('/')[4])).length
      const batch = (city: boolean) => getSalaryLocationBatch(code, city) ?? '-'
      const cityCounts = new Map<string, number>()
      for (const p of cityPages) cityCounts.set(p.path.split('/')[4], (cityCounts.get(p.path.split('/')[4]) ?? 0) + 1)
      const topCities = [...cityCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([s, n]) => `${s} ${n}`)
      const floorListings = await prisma.job.count({
        where: buildWhere({ countryCode: code, minAnnual: 100_000, isHundredKLocal: true, page: 1, pageSize: 1 }),
      })
      totalCountry += countryPages.length
      totalCity += cityPages.length
      totalCurated += curated
      totalHubs += hubs.length
      if (countryHub) totalCountryHubs++
      out.push(
        `| ${i + 1} | ${countryName(code) ?? code} (${code}) | ${c._count._all} | ${slug ?? '(none)'} | ${floorListings} | ${countryPages.length} (${batch(false)}) | ${countryHub ? 'yes' : '-'} | ${cityPages.length} | ${curated} (${batch(true)}) | ${hubs.map((h) => h.path.split('/')[3]).join(', ')} | ${observed.get(code) ?? 0} | ${topCities.join(', ')} |`,
      )
    }
    out.push('', `Total: ${totalCountry} country pages and ${totalCity} city pages (${totalCurated} in curated cities) and ${totalCountryHubs} country hubs and ${totalHubs} city hubs across ${countries.length} countries.`)
  } finally {
    await prisma.$disconnect()
  }
  const text = out.join('\n') + '\n'
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
