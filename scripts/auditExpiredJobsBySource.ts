// scripts/auditExpiredJobsBySource.ts
//
// READ-ONLY. Jobs expired in the last days, by source and by company, next to the jobs each source still lists. The
// expiry cycle (lib/jobs/expiry.ts) expires a job not updated for 7 days, and a job is updated only when its board is
// read, so a board the scrape cannot read (e.g. a Workday board refused with HTTP 429 on every run) loses its jobs a week
// later. The 2026-12-07 scrape expired 2,854 jobs, and its Workday retry job 753 more; this shows where they came from.
// A job's expiry time is taken from its expiresAt, which the expiry paths in lib/jobs/expiry.ts set to the time of expiry,
// so jobs expired for other reasons (closed at the source) are counted too. Some expired jobs carry an expiresAt in the
// future (about 400 on 2026-12-07, dated up to 2027-12; why is not known), so only expiry times up to now are counted. The company columns show the company's
// last scrape (status, error, time), which tells a board the scrape could not read from one whose jobs closed. Every
// statement is a SELECT in a READ ONLY transaction.
//
//   npx tsx scripts/auditExpiredJobsBySource.ts [--days=8] [--top=20]
import { prisma } from '../lib/prisma'

const arg = (name: string, fallback: number) => {
  const value = Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1])
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}
const DAYS = arg('days', 8)
const TOP = arg('top', 20)

type DayRow = { day: string; expired: bigint; workday: bigint }
type SourceRow = { source: string; last_day: bigint; last_days: bigint; live: bigint }
type CompanyRow = {
  company: string
  source: string
  expired: bigint
  live: bigint
  scrape_status: string | null
  scrape_error: string | null
  last_scraped: string | null
}

async function main() {
  const now = new Date()
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60 * 1000)
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const [days, sources, companies] = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    const days = await tx.$queryRaw<DayRow[]>`
      SELECT to_char(date_trunc('day', "expiresAt"), 'YYYY-MM-DD') AS day, count(*) AS expired,
             count(*) FILTER (WHERE source = 'ats:workday') AS workday
      FROM "Job" WHERE "isExpired" = true AND "expiresAt" >= ${since} AND "expiresAt" <= ${now}
      GROUP BY 1 ORDER BY 1`
    const sources = await tx.$queryRaw<SourceRow[]>`
      SELECT source,
             count(*) FILTER (WHERE "isExpired" AND "expiresAt" >= ${dayAgo} AND "expiresAt" <= ${now}) AS last_day,
             count(*) FILTER (WHERE "isExpired" AND "expiresAt" >= ${since} AND "expiresAt" <= ${now}) AS last_days,
             count(*) FILTER (WHERE NOT "isExpired") AS live
      FROM "Job" GROUP BY source
      HAVING count(*) FILTER (WHERE "isExpired" AND "expiresAt" >= ${since} AND "expiresAt" <= ${now}) > 0
      ORDER BY last_days DESC LIMIT ${TOP}`
    const companies = await tx.$queryRaw<CompanyRow[]>`
      SELECT coalesce(c.slug, j.company) AS company, j.source, count(*) AS expired,
             (SELECT count(*) FROM "Job" l WHERE l."companyId" = j."companyId" AND l.source = j.source AND NOT l."isExpired") AS live,
             c."scrapeStatus" AS scrape_status, left(c."scrapeError", 60) AS scrape_error,
             to_char(c."lastScrapedAt", 'YYYY-MM-DD HH24:MI') AS last_scraped
      FROM "Job" j LEFT JOIN "Company" c ON c.id = j."companyId"
      WHERE j."isExpired" = true AND j."expiresAt" >= ${since} AND j."expiresAt" <= ${now}
      GROUP BY j."companyId", c.slug, j.company, j.source, c."scrapeStatus", c."scrapeError", c."lastScrapedAt"
      ORDER BY expired DESC LIMIT ${TOP}`
    return [days, sources, companies] as const
  })

  console.log(`Jobs expired in the last ${DAYS} days (by expiresAt, UTC day)`)
  for (const d of days) console.log(`  ${d.day}: ${d.expired} expired, ${d.workday} of them Workday`)
  console.log(`\nBy source (top ${TOP}): expired in the last 24 h / last ${DAYS} days / not expired`)
  for (const s of sources) console.log(`  ${s.source}: ${s.last_day} / ${s.last_days} / ${s.live}`)
  console.log(`\nBy company (top ${TOP}, last ${DAYS} days): expired, not expired, last scrape`)
  for (const c of companies) {
    const scrape = c.scrape_status ? `${c.scrape_status}${c.scrape_error ? ` (${c.scrape_error})` : ''} at ${c.last_scraped}` : 'no ATS scrape'
    console.log(`  ${c.company} [${c.source}]: ${c.expired} expired, ${c.live} not expired; last scrape ${scrape}`)
  }
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
