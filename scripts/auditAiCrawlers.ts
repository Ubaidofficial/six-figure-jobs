// scripts/auditAiCrawlers.ts
//
// How often AI crawlers read our pages, from the AiCrawlerHit counts the proxy keeps (lib/analytics/aiCrawlerHits.ts):
// per crawler and day, by kind of page, the most-read pages, the reads of /llms.txt, and how many reads hit a closed
// job (410). Compare the "user" crawlers' reads (ChatGPT-User: a person asked a question just now) with the visits GA4
// credits to chatgpt.com in the same days: reads with few visits mean we are read but not clicked.
// Every statement is a SELECT in a READ ONLY transaction. Run: npx tsx scripts/auditAiCrawlers.ts [--days=14]

import { appendFileSync } from 'node:fs'

import { AI_CRAWLERS, isPreviewImagePath } from '../lib/analytics/aiCrawlerHits'

type Row = { day: Date; bot: string; path: string; hits: number; goneHits: number }

/** Pure: the kind of page a path is, by its first segment (/job/x -> "/job", / -> "/"). */
export function pageKind(path: string): string {
  const first = path.split('/')[1]
  return first ? `/${first}` : '/'
}

function sumBy(rows: Row[], key: (r: Row) => string): [string, { hits: number; gone: number }][] {
  const m = new Map<string, { hits: number; gone: number }>()
  for (const r of rows) {
    const k = key(r)
    const v = m.get(k) ?? { hits: 0, gone: 0 }
    v.hits += r.hits
    v.gone += r.goneHits
    m.set(k, v)
  }
  return [...m.entries()].sort((a, b) => b[1].hits - a[1].hits)
}

async function main() {
  const daysArg = process.argv.find((a) => a.startsWith('--days='))
  const days = Math.min(Math.max(Number(daysArg?.split('=')[1]) || 14, 1), 90)
  const out: string[] = [`## AI crawler reads, last ${days} days (UTC)`, '']
  const { prisma } = await import('../lib/prisma')
  let rows: Row[] = []
  try {
    rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
      return tx.$queryRaw<Row[]>`
        SELECT "day", "bot", "path", "hits", "goneHits" FROM "AiCrawlerHit"
        WHERE "day" >= (now() AT TIME ZONE 'UTC')::date - ${days - 1}::int`
    })
  } catch (error) {
    out.push(`Could not read AiCrawlerHit (is migration 20261205020000_add_ai_crawler_hit applied?): ${(error as Error).message}`)
  } finally {
    await prisma.$disconnect()
  }

  // Social preview images were counted until 2026-12-05; they are not page reads.
  rows = rows.filter((r) => !isPreviewImagePath(r.path))

  if (rows.length > 0) {
    const kindOf = new Map<string, string>(AI_CRAWLERS.map((c) => [c.name, c.kind]))
    const total = rows.reduce((s, r) => s + r.hits, 0)
    const gone = rows.reduce((s, r) => s + r.goneHits, 0)
    out.push(`${total} reads by AI crawlers, ${gone} of them of closed jobs (410).`, '')

    out.push('### By crawler', '', '| Crawler | Kind | Reads | Closed jobs (410) | Pages |', '|---|---|---|---|---|')
    for (const [bot, v] of sumBy(rows, (r) => r.bot)) {
      const pages = new Set(rows.filter((r) => r.bot === bot).map((r) => r.path)).size
      out.push(`| ${bot} | ${kindOf.get(bot) ?? '?'} | ${v.hits} | ${v.gone} | ${pages} |`)
    }

    const daysSeen = [...new Set(rows.map((r) => r.day.toISOString().slice(0, 10)))].sort()
    const bots = sumBy(rows, (r) => r.bot).map(([b]) => b)
    out.push('', '### By day', '', `| Day | ${bots.join(' | ')} |`, `|---|${bots.map(() => '---').join('|')}|`)
    for (const d of daysSeen) {
      const dayRows = rows.filter((r) => r.day.toISOString().slice(0, 10) === d)
      out.push(`| ${d} | ${bots.map((b) => dayRows.filter((r) => r.bot === b).reduce((s, r) => s + r.hits, 0)).join(' | ')} |`)
    }

    out.push('', '### By kind of page', '', '| Page kind | Reads | Closed jobs (410) |', '|---|---|---|')
    for (const [k, v] of sumBy(rows, (r) => pageKind(r.path)).slice(0, 25)) out.push(`| ${k} | ${v.hits} | ${v.gone} |`)

    const llms = rows.filter((r) => r.path === '/llms.txt')
    out.push('', `### /llms.txt: ${llms.reduce((s, r) => s + r.hits, 0)} reads`)
    for (const [bot, v] of sumBy(llms, (r) => r.bot)) out.push(`- ${bot}: ${v.hits}`)

    for (const bot of bots.slice(0, 4)) {
      out.push('', `### Most-read pages: ${bot}`, '')
      for (const [path, v] of sumBy(rows.filter((r) => r.bot === bot), (r) => r.path).slice(0, 25)) {
        out.push(`- ${v.hits} × ${path}${v.gone ? ` (${v.gone} × 410)` : ''}`)
      }
    }
  } else if (out.length === 2) {
    out.push('No reads recorded yet.')
  }

  const text = out.join('\n') + '\n'
  process.stdout.write(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
}
