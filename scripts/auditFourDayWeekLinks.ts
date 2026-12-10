// scripts/auditFourDayWeekLinks.ts
//
// READ-ONLY. Where 4dayweek.io jobs' links lead: the page link (`url`), the apply link (`applyUrl`) and `sourceRef` (the
// part of the API's own link after "/job/", set when the job is imported; lib/scrapers/fourdayweek.ts), counted by host
// for live jobs and for jobs expired in the last 24 hours. Many 4dayweek jobs shared one apply link
// (https://4dayweek.aiapply.co/product/auto-apply/form, duplicate_apply_url, 2026-12-10), so the self-heal expired all but
// one each day. Every statement is a SELECT in a READ ONLY transaction.
//
//   npx tsx scripts/auditFourDayWeekLinks.ts
import { appendFileSync } from 'node:fs'

const host = (u: string | null) => {
  if (!u) return '(none)'
  try {
    return new URL(u).hostname + new URL(u).pathname.replace(/[0-9a-f-]{20,}.*$/i, '…').slice(0, 40)
  } catch {
    return `(not a URL: ${u.slice(0, 40)})`
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const { prisma } = await import('../lib/prisma')
  const out: string[] = ['## 4dayweek.io jobs: where their links lead (read-only)', '']
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000)
        const rows = await tx.job.findMany({
          where: { source: 'board:4dayweek', OR: [{ isExpired: false }, { updatedAt: { gte: since } }] },
          select: { id: true, isExpired: true, url: true, applyUrl: true, sourceRef: true, createdAt: true, lastSeenAt: true },
        })
        const counts = new Map<string, number>()
        for (const r of rows) {
          const k = `${r.isExpired ? 'expired' : 'live'} · created ${r.createdAt.toISOString().slice(0, 10)} · url ${host(r.url)} · apply ${host(r.applyUrl)} · sourceRef ${r.sourceRef ? (r.sourceRef.startsWith('http') ? host(r.sourceRef) : 'slug') : '(none)'}`
          counts.set(k, (counts.get(k) ?? 0) + 1)
        }
        out.push(`${rows.length} 4dayweek jobs live or expired in the last 24 hours.`, '')
        for (const [k, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) out.push(`- ${n} × ${k}`)
        out.push('', 'Examples with an aiapply link:')
        for (const r of rows.filter((r) => /aiapply/i.test(r.applyUrl ?? '')).slice(0, 5)) {
          out.push(`- ${r.id} url=${r.url} sourceRef=${r.sourceRef} seen=${r.lastSeenAt?.toISOString().slice(0, 16)}`)
        }
      },
      { timeout: 60_000 },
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
