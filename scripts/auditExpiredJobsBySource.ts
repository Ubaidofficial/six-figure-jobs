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
// With --source=<source> (e.g. ats:greenhouse) it also lists that source's jobs expired in the last 24 h: when each was
// last seen (a job not seen for 7 days is the 7-day rule; one seen within the week closed at the source or was a
// duplicate), by company, with the company's last scrape and whether an older company record holds the same ATS board
// (the scrape reads such a board once, through the older record; scripts/dailyScrapeV2.ts).
//
//   npx tsx scripts/auditExpiredJobsBySource.ts [--days=8] [--top=20] [--source=ats:greenhouse]
import { prisma } from '../lib/prisma'

const arg = (name: string, fallback: number) => {
  const value = Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1])
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}
const DAYS = arg('days', 8)
const TOP = arg('top', 20)
const SOURCE = process.argv.find((a) => a.startsWith('--source='))?.split('=')[1] || null

type DayRow = { day: string; expired: bigint; workday: bigint }
type SourceRow = { source: string; last_day: bigint; last_days: bigint; live: bigint }
type SeenRow = { seen_day: string | null; expired: bigint }
type SourceCompanyRow = {
  company: string
  expired: bigint
  not_seen_week: bigint
  live: bigint
  last_seen: string | null
  scrape_status: string | null
  scrape_error: string | null
  last_scraped: string | null
  older_record: string | null
}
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
  const [days, sources, companies, seen, bySourceCompany] = await prisma.$transaction(async (tx) => {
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
    // One source's last 24 h: when the expired jobs were last seen, and by company.
    const seen = SOURCE
      ? await tx.$queryRaw<SeenRow[]>`
          SELECT to_char(date_trunc('day', "lastSeenAt"), 'YYYY-MM-DD') AS seen_day, count(*) AS expired
          FROM "Job" WHERE source = ${SOURCE} AND "isExpired" AND "expiresAt" >= ${dayAgo} AND "expiresAt" <= ${now}
          GROUP BY 1 ORDER BY 1 NULLS FIRST`
      : []
    const bySourceCompany = SOURCE
      ? await tx.$queryRaw<SourceCompanyRow[]>`
          SELECT coalesce(c.slug, j.company) AS company, count(*) AS expired,
                 count(*) FILTER (WHERE j."lastSeenAt" IS NULL OR j."lastSeenAt" < j."expiresAt" - interval '7 days') AS not_seen_week,
                 (SELECT count(*) FROM "Job" l WHERE l."companyId" = j."companyId" AND l.source = ${SOURCE} AND NOT l."isExpired") AS live,
                 to_char(max(j."lastSeenAt"), 'YYYY-MM-DD HH24:MI') AS last_seen,
                 c."scrapeStatus" AS scrape_status, left(c."scrapeError", 60) AS scrape_error,
                 to_char(c."lastScrapedAt", 'YYYY-MM-DD HH24:MI') AS last_scraped,
                 (SELECT o.slug FROM "Company" o
                   WHERE o.id <> c.id AND lower(o."atsProvider") = lower(c."atsProvider")
                     AND rtrim(lower(trim(o."atsUrl")), '/') = rtrim(lower(trim(c."atsUrl")), '/')
                     AND o."createdAt" < c."createdAt"
                   ORDER BY o."createdAt" LIMIT 1) AS older_record
          FROM "Job" j LEFT JOIN "Company" c ON c.id = j."companyId"
          WHERE j.source = ${SOURCE} AND j."isExpired" AND j."expiresAt" >= ${dayAgo} AND j."expiresAt" <= ${now}
          GROUP BY j."companyId", c.id, c.slug, j.company, c."scrapeStatus", c."scrapeError", c."lastScrapedAt", c."atsProvider", c."atsUrl", c."createdAt"
          ORDER BY expired DESC LIMIT ${TOP}`
      : []
    return [days, sources, companies, seen, bySourceCompany] as const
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
  if (!SOURCE) return
  const total = seen.reduce((n, r) => n + Number(r.expired), 0)
  console.log(`\n${SOURCE}: ${total} expired in the last 24 h, by the day each was last seen (UTC)`)
  for (const r of seen) console.log(`  ${r.seen_day ?? 'never'}: ${r.expired}`)
  console.log(`\n${SOURCE} by company (top ${TOP}, last 24 h): expired (not seen for 7 days), not expired, last seen, last scrape`)
  for (const c of bySourceCompany) {
    const scrape = c.scrape_status ? `${c.scrape_status}${c.scrape_error ? ` (${c.scrape_error})` : ''} at ${c.last_scraped}` : 'no ATS scrape'
    const shared = c.older_record ? `; board read through older record ${c.older_record}` : ''
    console.log(`  ${c.company}: ${c.expired} (${c.not_seen_week}), ${c.live} not expired; last seen ${c.last_seen ?? 'never'}; last scrape ${scrape}${shared}`)
  }
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
