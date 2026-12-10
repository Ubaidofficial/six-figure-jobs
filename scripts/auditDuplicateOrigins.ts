// scripts/auditDuplicateOrigins.ts
//
// READ-ONLY. Where the duplicates the Data Quality Guard's self-heal expired came from. On the mornings the twice-weekly
// scrape (daily-scrape.yml, Monday and Thursday 06:00 UTC) runs, the guard at about 07:10 expires far more duplicates
// (2026-12-07: 88 cross-source and 165 with a shared apply link; 2026-12-10: 77 and 100) than on other days (0-2). This
// lists, for each job the self-heal expired in a time window (its updatedAt, which the self-heal sets), when it was
// created and last seen, its source and company, and the other job with the same apply link: whether the scrape created
// the copy (a new row) or refreshed an older one. Every statement is a SELECT in a READ ONLY transaction.
//
//   npx tsx scripts/auditDuplicateOrigins.ts --from=2026-12-10T07:10:16Z --to=2026-12-10T07:10:22Z --since=2026-12-10T06:13:00Z [--by=seen]
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=')

type Row = {
  id: string
  source: string
  company: string
  title: string
  created_at: Date
  last_seen_at: Date | null
  apply_host: string | null
  apply_url: string | null
  url: string | null
  other_id: string | null
  other_source: string | null
  other_company: string | null
  other_created_at: Date | null
  other_expired: boolean | null
  same_company: boolean | null
  expired: boolean
  updated_at: Date
  other_apply_url: string | null
  other_updated_at: Date | null
}

// --by=seen: jobs a run touched (lastSeenAt in the window) that share their apply link with another job, live or not,
// instead of jobs expired in the window.
const BY_SEEN = arg('by') === 'seen'

async function window(from: Date, to: Date, since: Date) {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    return tx.$queryRaw<Row[]>`
      SELECT e.id, e.source, e.company, e.title, e."createdAt" AS created_at, e."lastSeenAt" AS last_seen_at,
             substring(e."applyUrl" from '^https?://([^/]+)') AS apply_host, e."applyUrl" AS apply_url, e.url,
             k.id AS other_id, k.source AS other_source, k.company AS other_company, k."createdAt" AS other_created_at,
             k."isExpired" AS other_expired, (k."companyId" = e."companyId") AS same_company,
             e."isExpired" AS expired, e."updatedAt" AS updated_at, k."applyUrl" AS other_apply_url, k."updatedAt" AS other_updated_at
      FROM "Job" e
      LEFT JOIN LATERAL (
        SELECT * FROM "Job" k
        WHERE k."applyUrl" = e."applyUrl" AND k.id <> e.id
        ORDER BY k."isExpired" ASC, k."createdAt" ASC
        LIMIT 1
      ) k ON true
      WHERE ${
        BY_SEEN
          ? Prisma.sql`e."lastSeenAt" >= ${from} AND e."lastSeenAt" < ${to} AND k.id IS NOT NULL`
          : Prisma.sql`e."isExpired" = true AND e."updatedAt" >= ${from} AND e."updatedAt" < ${to}`
      }
      ORDER BY e."createdAt" DESC`
  })

  const count = (pick: (r: Row) => string) => {
    const m = new Map<string, number>()
    for (const r of rows) m.set(pick(r), (m.get(pick(r)) ?? 0) + 1)
    return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}  ${k}`).join('\n    ')
  }
  console.log(`  state now: ${rows.filter((r) => !r.expired).length} live, ${rows.filter((r) => r.expired).length} expired; other copy live: ${rows.filter((r) => r.other_id && !r.other_expired).length}`)
  const origin = (r: Row) =>
    r.created_at >= since ? 'created by this run' : r.last_seen_at && r.last_seen_at >= since ? 'older row, seen by this run' : 'older row, not seen by this run'
  const pair = (r: Row) =>
    r.other_id
      ? `${r.source} expired, kept ${r.other_source}${r.same_company ? ' (same company)' : ' (other company)'}${r.other_created_at && r.other_created_at >= since ? ', kept copy also new' : ''}`
      : 'no other job with this apply link (cross-source rule)'

  console.log(`\n== expired ${from.toISOString()} .. ${to.toISOString()}: ${rows.length} jobs (run started ${since.toISOString()})`)
  console.log(`  by origin:\n    ${count(origin)}`)
  console.log(`  by pair:\n    ${count(pair)}`)
  console.log(`  by apply host:\n    ${count((r) => r.apply_host ?? 'none')}`)
  console.log(`  apply link differs from the job's own page link: ${rows.filter((r) => r.other_id && r.apply_url !== r.url).length} of ${rows.filter((r) => r.other_id).length} with a copy`)
  console.log('  examples (up to 4 per pair):')
  const perPair = new Map<string, Row[]>()
  for (const r of rows) perPair.set(pair(r), [...(perPair.get(pair(r)) ?? []), r].slice(0, 4))
  for (const r of [...perPair.values()].flat()) {
    console.log(
      `    ${r.id} | ${r.source} | ${r.company} | ${r.title.slice(0, 60)} | created ${r.created_at.toISOString()} | seen ${r.last_seen_at?.toISOString() ?? '-'} | ${r.expired ? 'expired' : 'live'} updated ${r.updated_at.toISOString()}` +
        (r.other_id ? `\n      link ${r.apply_url} | url ${r.url}` : '') +
        (r.other_id
          ? ` || other ${r.other_id} | ${r.other_source} | ${r.other_company} | created ${r.other_created_at?.toISOString()} | ${r.other_expired ? 'expired' : 'live'} updated ${r.other_updated_at?.toISOString()}`
          : ''),
    )
  }
}

type BoardRow = { board: string; companies: string; n: bigint }

/** ATS boards that more than one company record points at: each scrape reads them once per record. */
async function sharedBoards() {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    return tx.$queryRaw<BoardRow[]>`
      SELECT lower("atsProvider") || ':' || lower(coalesce("atsSlug", "atsUrl")) AS board,
             string_agg(name || ' (' || slug || ')', ', ' ORDER BY name) AS companies, count(*) AS n
      FROM "Company"
      WHERE "atsProvider" IS NOT NULL AND coalesce("atsSlug", "atsUrl") IS NOT NULL
      GROUP BY 1 HAVING count(*) > 1
      ORDER BY 3 DESC, 1`
  })
  console.log(`\n== ATS boards held by more than one company record: ${rows.length}`)
  for (const r of rows.slice(0, 60)) console.log(`    ${r.board} (${r.n}): ${r.companies}`)
}

async function main() {
  const from = arg('from')
  const to = arg('to')
  const since = arg('since')
  if (!from || !to || !since) throw new Error('pass --from, --to and --since (ISO times)')
  await window(new Date(from), new Date(to), new Date(since))
  await sharedBoards()
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
