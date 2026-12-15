// scripts/auditGreenhouseOffices.ts
//
// READ-ONLY. Listed Greenhouse jobs with no country (the quality finding `missing_country`): what their board's public
// API says about each one's location and offices. Greenhouse jobs at a bare "Hybrid" had no country, and the scraper
// (lib/scrapers/ats/greenhouse.ts) reads only `location.name`. Reads the database in a READ ONLY transaction and the
// same public board endpoint the daily scrape reads (boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true), once
// per board. Writes nothing.
//
//   npx tsx scripts/auditGreenhouseOffices.ts
import { appendFileSync } from 'node:fs'

import { buildWhere } from '../lib/jobs/queryJobs'
import { extractBoardSlug } from '../lib/scrapers/ats/greenhouse'

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const { prisma } = await import('../lib/prisma')
  const out: string[] = ['## Greenhouse jobs with no country: what their board says (read-only)', '']
  let rows: Array<{ id: string; externalId: string | null; title: string; locationRaw: string | null; atsUrl: string | null }> = []
  try {
    rows = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
        const jobs = await tx.job.findMany({
          where: { AND: [buildWhere({}), { countryCode: null }, { source: 'ats:greenhouse' }] },
          select: { id: true, externalId: true, title: true, locationRaw: true, companyRef: { select: { atsUrl: true } } },
          take: 200,
        })
        return jobs.map((j) => ({ id: j.id, externalId: j.externalId, title: j.title, locationRaw: j.locationRaw, atsUrl: j.companyRef?.atsUrl ?? null }))
      },
      { timeout: 60_000 },
    )
  } finally {
    await prisma.$disconnect()
  }
  out.push(`${rows.length} listed Greenhouse jobs have no country.`, '')
  const boards = new Map<string, any[] | null>()
  for (const r of rows) {
    const slug = r.atsUrl ? extractBoardSlug(r.atsUrl) : null
    if (!slug) {
      out.push(`- ${r.id} "${r.locationRaw}": no board slug (${r.atsUrl ?? 'no atsUrl'})`)
      continue
    }
    if (!boards.has(slug)) {
      try {
        const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`)
        boards.set(slug, res.ok ? ((await res.json()) as any).jobs ?? [] : null)
      } catch {
        boards.set(slug, null)
      }
    }
    const job = boards.get(slug)?.find((j: any) => String(j.id) === r.externalId)
    const offices = job?.offices?.map((o: any) => [o.name, typeof o.location === 'string' ? o.location : o.location?.name].filter(Boolean).join(' / ')) ?? []
    out.push(`- ${r.id} [${slug}] "${r.locationRaw}" → location.name=${JSON.stringify(job?.location?.name ?? null)} offices=${JSON.stringify(offices)}${job ? '' : ' (not on the board now)'}`)
  }
  const text = out.join('\n') + '\n'
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
