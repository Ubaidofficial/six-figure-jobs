// scripts/explainSlowQueries.ts
//
// Read-only performance report for the production database (workflow "database performance").
// 1. Runs the site's own listing queries (queryJobs for the US country page and /jobs, and the listing COUNT that was 58%
//    of slow-query time on 2026-11-29) and records the SQL Prisma sends, with its parameters.
// 2. Runs EXPLAIN (ANALYZE, BUFFERS) on each distinct statement, one at a time, inside a READ ONLY transaction with a
//    60-second statement timeout. EXPLAIN ANALYZE executes the SELECT, so each costs about what one page load costs.
// 3. Adds database health facts: settings, table and index sizes and use, dead rows, vacuum/analyze times, cache hit
//    ratio, connections by state, and pg_stat_statements' top entries when that extension is installed.
// Nothing here writes. Output goes to stdout and, in Actions, the run summary. No connection details are printed.
//
// Needs SLOW_QUERY_LOG_MS set (any value) so lib/prisma emits query events; the workflow sets a value no query reaches.

import { appendFileSync } from 'node:fs'
import 'dotenv/config'

type Captured = { label: string; query: string; params: string }

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (Array.isArray(value)) return `ARRAY[${value.map(literal).join(', ')}]`
  return `'${String(value).replace(/'/g, "''")}'`
}

/** Puts Prisma's logged parameters into the SQL as literals, so Postgres infers their types from the columns. */
function inlineParams(query: string, paramsJson: string): string {
  const params = JSON.parse(paramsJson) as unknown[]
  return query.replace(/\$(\d+)/g, (_, n: string) => literal(params[Number(n) - 1]))
}

const HEALTH: Array<{ title: string; sql: string }> = [
  { title: 'Server', sql: `SELECT version() AS version` },
  {
    title: 'Settings',
    sql: `SELECT name, setting, unit FROM pg_settings WHERE name IN ('shared_buffers','work_mem','effective_cache_size',
      'maintenance_work_mem','max_connections','random_page_cost','effective_io_concurrency','jit',
      'max_parallel_workers_per_gather','max_worker_processes','dynamic_shared_memory_type','autovacuum',
      'default_statistics_target') ORDER BY name`,
  },
  {
    title: 'Tables (Job, Company)',
    sql: `SELECT relname AS table, n_live_tup AS live_rows, n_dead_tup AS dead_rows,
      pg_size_pretty(pg_relation_size(relid)) AS heap, pg_size_pretty(pg_total_relation_size(relid)) AS total,
      seq_scan, idx_scan, last_vacuum, last_autovacuum, last_analyze, last_autoanalyze
      FROM pg_stat_user_tables WHERE relname IN ('Job','Company') ORDER BY relname`,
  },
  {
    title: 'Job indexes (size and times used since stats reset)',
    sql: `SELECT s.indexrelname AS index, pg_size_pretty(pg_relation_size(s.indexrelid)) AS size, s.idx_scan AS scans,
      i.indexdef AS definition
      FROM pg_stat_user_indexes s JOIN pg_indexes i ON i.indexname = s.indexrelname AND i.tablename = s.relname
      WHERE s.relname = 'Job' ORDER BY s.idx_scan DESC`,
  },
  {
    title: 'Cache hit ratio (Job heap and indexes)',
    sql: `SELECT relname AS table,
      round(100.0 * heap_blks_hit / NULLIF(heap_blks_hit + heap_blks_read, 0), 2) AS heap_hit_pct,
      round(100.0 * idx_blks_hit / NULLIF(idx_blks_hit + idx_blks_read, 0), 2) AS index_hit_pct
      FROM pg_statio_user_tables WHERE relname IN ('Job','Company') ORDER BY relname`,
  },
  {
    title: 'Connections by state (this database)',
    sql: `SELECT coalesce(state, 'background') AS state, count(*)::int AS connections
      FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1 ORDER BY 2 DESC`,
  },
]

const STATEMENTS_SQL = `SELECT calls, round(total_exec_time)::bigint AS total_ms, round(mean_exec_time)::bigint AS mean_ms,
  rows, left(regexp_replace(query, '\\s+', ' ', 'g'), 300) AS query
  FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  ORDER BY total_exec_time DESC LIMIT 15`

function toTable(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '_no rows_'
  const cols = Object.keys(rows[0])
  const cell = (v: unknown) =>
    String(v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? v.toString() : v ?? '').replace(/\|/g, '\\|')
  return [
    `| ${cols.join(' | ')} |`,
    `| ${cols.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${cols.map((c) => cell(r[c])).join(' | ')} |`),
  ].join('\n')
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  if (!process.env.SLOW_QUERY_LOG_MS) throw new Error('SLOW_QUERY_LOG_MS must be set so Prisma emits query events')
  const { prisma } = await import('../lib/prisma')
  const { queryJobs, buildWhere } = await import('../lib/jobs/queryJobs')

  const captured: Captured[] = []
  let label = ''
  ;(prisma as any).$on('query', (e: { query: string; params: string }) => {
    if (label) captured.push({ label, query: e.query, params: e.params })
  })

  const cases: Array<{ label: string; run: () => Promise<unknown> }> = [
    { label: 'listing COUNT (all jobs)', run: () => prisma.job.count({ where: buildWhere({}) }) },
    { label: 'listing COUNT (US)', run: () => prisma.job.count({ where: buildWhere({ countryCode: 'US' }) }) },
    { label: 'queryJobs: /jobs/location/united-states page 1', run: () => queryJobs({ page: 1, pageSize: 24, sortBy: 'date', countryCode: 'US' }) },
    { label: 'queryJobs: /jobs page 1', run: () => queryJobs({ page: 1, pageSize: 20, sortBy: 'date' }) },
  ]
  for (const c of cases) {
    label = c.label
    const started = Date.now()
    await c.run()
    console.log(`[explain] ran "${c.label}" in ${Date.now() - started} ms`)
  }
  label = ''

  // One EXPLAIN per distinct statement; the first label that issued it names it.
  const distinct = new Map<string, Captured>()
  for (const c of captured) if (!distinct.has(c.query)) distinct.set(c.query, c)

  const parts: string[] = ['## Database performance report', '', `Run at ${new Date().toISOString()}. Read-only.`, '']
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY') // must be the first statement in the transaction
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '60s'`)

      for (const h of HEALTH) {
        const rows = (await tx.$queryRawUnsafe(h.sql)) as Array<Record<string, unknown>>
        parts.push(`### ${h.title}`, '', toTable(rows), '')
      }

      const ext = (await tx.$queryRawUnsafe(
        `SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements'`,
      )) as unknown[]
      parts.push('### Top statements by total time (pg_stat_statements)', '')
      if (ext.length) {
        const rows = (await tx.$queryRawUnsafe(STATEMENTS_SQL)) as Array<Record<string, unknown>>
        parts.push(toTable(rows), '')
      } else {
        parts.push('_pg_stat_statements is not installed._', '')
      }

      parts.push(`### EXPLAIN (ANALYZE, BUFFERS): ${distinct.size} distinct statements`, '')
      for (const c of distinct.values()) {
        parts.push(`#### ${c.label}`, '')
        try {
          const sql = inlineParams(c.query, c.params)
          const rows = (await tx.$queryRawUnsafe(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`)) as Array<Record<string, string>>
          const plan = rows.map((r) => r['QUERY PLAN']).join('\n')
          parts.push('```sql', c.query.replace(/\s+/g, ' ').slice(0, 2000), '```', '```', plan, '```', '')
        } catch (err) {
          // A failed statement aborts the transaction; report it and stop the EXPLAIN part there.
          parts.push(`_EXPLAIN failed: ${(err as Error).message.split('\n')[0].slice(0, 300)}_`, '')
          break
        }
      }
    },
    { timeout: 15 * 60 * 1000, maxWait: 30_000 },
  )

  const report = parts.join('\n')
  console.log(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
