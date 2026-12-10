// scripts/auditDuplicateApplyUrls.ts
//
// READ-ONLY. The quality finding `duplicate_apply_url` (lib/quality/checks.ts): two or more live jobs with one apply link.
// The self-heal (scripts/remediate-data-quality.ts) expires all but one after each freehire sync and in the Data Quality
// Guard, so the guard's own audit passes and never names the rows. This lists the live groups as they are now, every row
// with its source, company, dates and id, plus the expired rows with the same link, so the import that made the second
// copy can be read off: a new row (created after the last self-heal) or an old one brought back (created long before).
// Every statement is a SELECT in a READ ONLY transaction.
//
//   npx tsx scripts/auditDuplicateApplyUrls.ts [--top=40]
import { appendFileSync } from 'node:fs'

const TOP = Number(process.argv.find((a) => a.startsWith('--top='))?.slice(6) ?? 40)

type Row = {
  id: string
  source: string
  externalId: string | null
  companyId: string | null
  company: string
  title: string
  applyUrl: string | null
  isExpired: boolean
  createdAt: Date
  updatedAt: Date
  lastSeenAt: Date | null
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : '-')

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const { prisma } = await import('../lib/prisma')
  const out: string[] = ['## Live jobs sharing one apply link (read-only)', '']
  const select = {
    id: true, source: true, externalId: true, companyId: true, company: true, title: true, applyUrl: true,
    isExpired: true, createdAt: true, updatedAt: true, lastSeenAt: true,
  }
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
        const live = await tx.job.findMany({ where: { isExpired: false, applyUrl: { not: null } }, select: { id: true, applyUrl: true } })
        const byLink = new Map<string, number>()
        for (const r of live) byLink.set((r.applyUrl as string).trim(), (byLink.get((r.applyUrl as string).trim()) ?? 0) + 1)
        const links = [...byLink.entries()].filter(([, n]) => n > 1).map(([l]) => l)
        out.push(`${links.length} links with two or more live jobs (${links.reduce((n, l) => n + (byLink.get(l) ?? 0) - 1, 0)} extra copies) among ${live.length} live jobs.`, '')
        if (!links.length) return
        const rows = (await tx.job.findMany({
          where: { applyUrl: { in: links } },
          select,
          orderBy: [{ applyUrl: 'asc' }, { createdAt: 'asc' }],
        })) as Row[]
        const pairs = new Map<string, number>()
        const groups = new Map<string, Row[]>()
        for (const r of rows) groups.set((r.applyUrl as string).trim(), [...(groups.get((r.applyUrl as string).trim()) ?? []), r])
        for (const g of groups.values()) {
          const kinds = g.filter((r) => !r.isExpired).map((r) => r.source).sort().join(' + ')
          pairs.set(kinds, (pairs.get(kinds) ?? 0) + 1)
        }
        out.push('Live sources per link: ' + [...pairs.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '), '')
        for (const [link, g] of [...groups.entries()].slice(0, TOP)) {
          out.push(`- ${link}`)
          for (const r of g) {
            out.push(
              `  - ${r.isExpired ? 'expired' : 'LIVE   '} ${r.id} [${r.source} ${r.externalId ?? '-'}] company=${r.companyId ?? '-'} (${r.company}) created=${day(r.createdAt)} updated=${day(r.updatedAt)} seen=${day(r.lastSeenAt)}: ${r.title.slice(0, 80)}`,
            )
          }
        }
      },
      { timeout: 120_000 },
    )
  } finally {
    await prisma.$disconnect()
  }
  const text = out.join('\n') + '\n'
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
