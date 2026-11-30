import type { Prisma } from '@prisma/client'
import {
  canonicalUrlLikePattern,
  EXPIRED_JOB_UPDATE_ERROR,
  retireExpiredJobUpdates,
  offOriginError,
  retireOffOriginRows,
  summarizePendingBacklog,
} from '../../lib/indexing/queueCleanup'
import { validateJobIndexingUrl } from '../../lib/indexing/safetyGates'

const ORIGIN = 'https://www.sixfigurejobs.net'

// Postgres LIKE with the default `\` escape, to check the pattern against real URLs.
function like(value: string, pattern: string): boolean {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\') re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    else if (ch === '%') re += '[\\s\\S]*'
    else if (ch === '_') re += '[\\s\\S]'
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`).test(value)
}

function fakeDb(result: { query?: unknown; execute?: number } = {}) {
  const queries: Prisma.Sql[] = []
  const executes: Prisma.Sql[] = []
  return {
    queries,
    executes,
    db: {
      $queryRaw: jest.fn(async (q: Prisma.Sql) => {
        queries.push(q)
        return result.query as any
      }),
      $executeRaw: jest.fn(async (q: Prisma.Sql) => {
        executes.push(q)
        return result.execute ?? 0
      }),
    },
  }
}

describe('canonicalUrlLikePattern', () => {
  const pattern = canonicalUrlLikePattern(ORIGIN)

  // The origin gate reads getSiteUrl(); CI sets SITE_URL to http://localhost:3000.
  const savedSiteUrl = process.env.SITE_URL
  beforeAll(() => {
    process.env.SITE_URL = ORIGIN
  })
  afterAll(() => {
    if (savedSiteUrl === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = savedSiteUrl
  })

  // URLs from the worker log of freehire-sync job 141932474760 (2026-11-30): all 36 removals picked were skipped
  // with origin_mismatch.
  const oldDomain = [
    'https://www.6figjobs.com/job/strategic-cuisines-district-sales-manager-j-1anz55t',
    'https://www.6figjobs.com/job/technical-recruiter-j-nxsw7b',
    'https://www.6figjobs.com/job/head-of-credit-j-1vhswop',
  ]
  const canonical = [
    'https://www.sixfigurejobs.net/job/senior-security-operations-engineer-j-abc123',
    'https://www.sixfigurejobs.net/job/x_y-j-1',
  ]

  it('does not match the old domain, which the origin gate rejects', () => {
    for (const url of oldDomain) {
      expect(validateJobIndexingUrl(url)).toMatchObject({ valid: false })
      expect(validateJobIndexingUrl(url).reason).toContain('origin_mismatch')
      expect(like(url, pattern)).toBe(false)
    }
  })

  it('matches URLs on the canonical origin, which the origin gate accepts', () => {
    for (const url of canonical) {
      expect(validateJobIndexingUrl(url)).toEqual({ valid: true })
      expect(like(url, pattern)).toBe(true)
    }
  })

  it('does not match a host that only starts with the canonical host', () => {
    expect(like('https://www.sixfigurejobs.net.example.com/job/a-j-1', pattern)).toBe(false)
    expect(like('https://sixfigurejobs.net/job/a-j-1', pattern)).toBe(false)
  })

  it('escapes LIKE wildcards in the origin', () => {
    const p = canonicalUrlLikePattern('https://a_b.example')
    expect(p).toBe('https://a\\_b.example/%')
    expect(like('https://a_b.example/job/x', p)).toBe(true)
    expect(like('https://aXb.example/job/x', p)).toBe(false)
  })
})

describe('retireOffOriginRows', () => {
  it('only counts in a dry run', async () => {
    const { db, queries, executes } = fakeDb({ query: [{ n: BigInt(1234) }] })
    await expect(retireOffOriginRows(db, { origin: ORIGIN, dryRun: true })).resolves.toBe(1234)
    expect(executes).toHaveLength(0)
    expect(queries).toHaveLength(1)
    expect(queries[0].sql).toMatch(/SELECT count\(\*\)/)
    expect(queries[0].sql).toMatch(/status = 'pending' AND url NOT LIKE \?/)
    expect(queries[0].values).toEqual([`${ORIGIN}/%`])
  })

  it('marks pending off-origin rows skipped and frees their pending dedupe key', async () => {
    const { db, queries, executes } = fakeDb({ execute: 61000 })
    await expect(retireOffOriginRows(db, { origin: ORIGIN, dryRun: false })).resolves.toBe(61000)
    expect(queries).toHaveLength(0)
    expect(executes).toHaveLength(1)
    const sql = executes[0].sql
    expect(sql).toMatch(/UPDATE "JobIndexingQueue"/)
    expect(sql).toMatch(/status = 'skipped'/)
    // a later enqueue for the job upserts on `<jobId>:<type>:pending`; the retired row must not hold that key
    expect(sql).toMatch(/"dedupeKey" = "jobId" \|\| ':' \|\| type \|\| ':skipped:' \|\| id/)
    expect(sql).toMatch(/WHERE status = 'pending' AND url NOT LIKE \?/)
    expect(executes[0].values).toEqual([offOriginError(ORIGIN), `${ORIGIN}/%`])
  })
})

describe('retireExpiredJobUpdates', () => {
  // The rows verifyJobIndexingUpdateSafety rejects at send time: no job (job_not_found_in_db) or an expired one
  // (job_is_marked_expired). Removals are never touched: an expired job is exactly what a removal is for.
  const staleWhere =
    /q\.status = 'pending' AND q\.type = 'URL_UPDATED'\s+AND NOT EXISTS \(SELECT 1 FROM "Job" j WHERE j\.id = q\."jobId" AND j\."isExpired" = false\)/

  it('only counts in a dry run', async () => {
    const { db, queries, executes } = fakeDb({ query: [{ n: BigInt(4650) }] })
    await expect(retireExpiredJobUpdates(db, { dryRun: true })).resolves.toBe(4650)
    expect(executes).toHaveLength(0)
    expect(queries[0].sql).toMatch(/SELECT count\(\*\)/)
    expect(queries[0].sql).toMatch(staleWhere)
    expect(queries[0].sql).not.toMatch(/URL_DELETED/)
  })

  it('marks pending updates of expired or deleted jobs skipped and frees their pending dedupe key', async () => {
    const { db, queries, executes } = fakeDb({ execute: 4650 })
    await expect(retireExpiredJobUpdates(db, { dryRun: false })).resolves.toBe(4650)
    expect(queries).toHaveLength(0)
    const sql = executes[0].sql
    expect(sql).toMatch(/UPDATE "JobIndexingQueue" q/)
    expect(sql).toMatch(/status = 'skipped'/)
    expect(sql).toMatch(/"dedupeKey" = q\."jobId" \|\| ':' \|\| q\.type \|\| ':skipped:' \|\| q\.id/)
    expect(sql).toMatch(staleWhere)
    expect(executes[0].values).toEqual([EXPIRED_JOB_UPDATE_ERROR])
  })
})

describe('summarizePendingBacklog', () => {
  it('reads only pending rows and turns counts into numbers', async () => {
    const { db, queries } = fakeDb({
      query: [
        { type: 'URL_DELETED', onOrigin: false, job: 'expired', announced: true, age: '>30d', n: BigInt(5) },
      ],
    })
    await expect(summarizePendingBacklog(db, ORIGIN)).resolves.toEqual([
      { type: 'URL_DELETED', onOrigin: false, job: 'expired', announced: true, age: '>30d', n: 5 },
    ])
    expect(queries[0].sql).toMatch(/WHERE q\.status = 'pending'/)
    expect(queries[0].values).toEqual([`${ORIGIN}/%`])
  })
})
