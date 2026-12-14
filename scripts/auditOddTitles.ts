// scripts/auditOddTitles.ts
//
// READ-ONLY. The quality finding `odd_title` (lib/quality/checks.ts): listed jobs whose title has "---", pay in it, or more
// than 110 characters (titleProblems, lib/admin/reviewQueue.ts). The snapshot shows five; this lists them all, with what
// the title cleaner (lib/jobs/cleanTitle.ts) would make of each, grouped by reason and source, so the next rule to fix can
// be read off. Every statement is a SELECT in a READ ONLY transaction.
//
//   npx tsx scripts/auditOddTitles.ts [--top=200]
import { appendFileSync } from 'node:fs'

import { titleProblems } from '../lib/admin/reviewQueue'
import { cleanJobTitle } from '../lib/jobs/cleanTitle'
import { buildWhere } from '../lib/jobs/queryJobs'

const TOP = Number(process.argv.find((a) => a.startsWith('--top='))?.slice(6) ?? 200)

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const { prisma } = await import('../lib/prisma')
  const out: string[] = ['## Listed jobs with an odd title (read-only)', '']
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
        const rows = await tx.job.findMany({ where: buildWhere({}), select: { id: true, source: true, title: true, locationRaw: true } })
        const odd = rows.map((r) => ({ ...r, problems: titleProblems(r.title) })).filter((r) => r.problems.length)
        const byReason = new Map<string, number>()
        for (const r of odd) for (const p of r.problems) {
          const k = p.endsWith('characters long') ? 'over 110 characters' : p
          byReason.set(k, (byReason.get(k) ?? 0) + 1)
        }
        const cleanable = odd.filter((r) => cleanJobTitle(r.title, { location: r.locationRaw }) !== r.title).length
        out.push(`${odd.length} listed jobs have an odd title; the cleaner would change ${cleanable} of them.`, '')
        out.push('By reason: ' + [...byReason.entries()].map(([k, n]) => `${k} ${n}`).join(', '), '')
        for (const r of odd.slice(0, TOP)) {
          const cleaned = cleanJobTitle(r.title, { location: r.locationRaw })
          out.push(`- [${r.problems.join(', ')}] ${r.source} ${r.id}: ${r.title}${cleaned !== r.title ? `\n    -> ${cleaned}` : ''}`)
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
