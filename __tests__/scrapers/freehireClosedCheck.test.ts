import axios from 'axios'

import {
  DEFAULT_REQUEST_GAP_MS,
  MAX_LOOKUPS_PER_RUN,
  checkClosedFreehireJobs,
  lookupFreehireJob,
  resolveFreehireSlug,
  upgradedDescription,
  type ActiveJob,
  type Lookup,
} from '../../lib/scrapers/freehireClosedCheck'

const expireJobsByIds = jest.fn()
jest.mock('axios')
jest.mock('../../lib/prisma', () => ({ prisma: {} }))
jest.mock('../../lib/jobs/expiry', () => ({ expireJobsByIds: (...a: unknown[]) => expireJobsByIds(...a) }))

const get = axios.get as jest.Mock

const job = (n: number, sourceRef: string | null = `slug-${n}`): ActiveJob => ({
  id: `job-${n}`,
  title: `Job ${n}`,
  externalId: `ext-${n}`,
  sourceRef,
})

const applyRefresh = jest.fn()

const run = (active: ActiveJob[], lookups: Record<string, Lookup>, extra: object = {}) =>
  checkClosedFreehireJobs({
    requestGapMs: 0,
    applyRefresh,
    loadActive: async () => active,
    lookup: async (slug) => lookups[slug] ?? { state: 'open' },
    resolve: async () => null,
    saveSlug: async () => {},
    ...extra,
  })

describe('lookupFreehireJob', () => {
  beforeEach(() => get.mockReset())

  it('reports an error at once on a long rate limit instead of waiting hours (once Retry-After was 49611 s)', async () => {
    get.mockRejectedValue({ response: { status: 429, headers: { 'retry-after': '49611' } } })
    const t0 = Date.now()
    expect(await lookupFreehireJob('a')).toEqual({
      state: 'error',
      quota: true,
      message: 'rate limited for 49611s (limit=- remaining=- reset=-)',
    })
    expect(get).toHaveBeenCalledTimes(1)
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  it('is closed only when freehire sets closed_at', async () => {
    get.mockResolvedValueOnce({ data: { data: { closed_at: '2026-11-04T10:00:00Z' } } })
    expect(await lookupFreehireJob('a')).toEqual({ state: 'closed', closedAt: '2026-11-04T10:00:00Z' })
    get.mockResolvedValueOnce({ data: { data: { closed_at: null } } })
    expect(await lookupFreehireJob('b')).toEqual({ state: 'open', description: null, reality: null, equity: null, viaRecruiter: false, requiresClearance: false })
    get.mockResolvedValueOnce({ data: { data: { closed_at: null, equity: 'salary_and_equity' } } })
    expect(await lookupFreehireJob('c')).toMatchObject({ state: 'open', equity: 'salary_and_equity' })
    get.mockResolvedValueOnce({ data: { data: { closed_at: null, via_recruiter: true, requires_clearance: true } } })
    expect(await lookupFreehireJob('d')).toMatchObject({ state: 'open', viaRecruiter: true, requiresClearance: true })
  })

  it('treats 404 as "gone" (never as a closure) and other failures as errors', async () => {
    get.mockRejectedValueOnce({ response: { status: 404 } })
    expect(await lookupFreehireJob('c')).toEqual({ state: 'gone' })
    get.mockRejectedValueOnce(new Error('socket hang up'))
    expect((await lookupFreehireJob('d')).state).toBe('error')
  })

  it('url-encodes the slug', async () => {
    get.mockResolvedValueOnce({ data: { data: {} } })
    await lookupFreehireJob('a/b c')
    expect(get.mock.calls[0][0]).toContain('a%2Fb%20c')
  })
})

describe('resolveFreehireSlug', () => {
  beforeEach(() => get.mockReset())
  it('returns the slug of the result whose external_id matches, else null', async () => {
    get.mockResolvedValue({ data: { data: [{ public_slug: 'other', external_id: 'x' }, { public_slug: 'mine', external_id: 'ext-1' }] } })
    expect(await resolveFreehireSlug('Job 1', 'ext-1')).toBe('mine')
    expect(await resolveFreehireSlug('Job 1', 'ext-9')).toBeNull()
  })
  it('returns null when the search fails', async () => {
    get.mockRejectedValue(new Error('boom'))
    expect(await resolveFreehireSlug('Job 1', 'ext-1')).toBeNull()
  })
})

describe('checkClosedFreehireJobs', () => {
  beforeEach(() => {
    expireJobsByIds.mockReset()
    expireJobsByIds.mockImplementation(async (ids: string[]) => ({ expired: ids.length }))
  })
  const many = Array.from({ length: 20 }, (_, i) => job(i))

  it('expires exactly the jobs freehire marks closed', async () => {
    const r = await run(many, { 'slug-3': { state: 'closed', closedAt: 'x' } })
    expect(r.status).toBe('ok')
    expect(r.closed.map((j) => j.id)).toEqual(['job-3'])
    expect(expireJobsByIds).toHaveBeenCalledWith(['job-3'])
    expect(r.open).toBe(19)
  })

  it('keeps a job freehire reports closed if the open search still lists it', async () => {
    const r = await run(many, { 'slug-3': { state: 'closed', closedAt: 'x' }, 'slug-4': { state: 'closed', closedAt: 'x' } }, {
      resolve: async (_t: string, ext: string) => (ext === 'ext-3' ? 'slug-3-open' : null),
    })
    expect(r.conflicts.map((j) => j.id)).toEqual(['job-3'])
    expect(r.closed.map((j) => j.id)).toEqual(['job-4'])
    expect(expireJobsByIds).toHaveBeenCalledWith(['job-4'])
  })

  it('a dry run reports but expires nothing', async () => {
    const r = await run(many, { 'slug-3': { state: 'closed', closedAt: 'x' } }, { dryRun: true })
    expect(r.closed).toHaveLength(1)
    expect(expireJobsByIds).not.toHaveBeenCalled()
  })

  it('never expires because of a 404 or a failed lookup', async () => {
    const r = await run(many, { 'slug-1': { state: 'gone' }, 'slug-2': { state: 'error', message: 'x' } })
    expect(r.gone).toBe(1)
    expect(r.errors).toBe(1)
    expect(r.closed).toHaveLength(0)
    expect(expireJobsByIds).not.toHaveBeenCalled()
  })

  it('looks up at most maxLookups jobs, the least recently refreshed first', async () => {
    const dated = Array.from({ length: 6 }, (_, i) => ({ ...job(i), updatedAt: new Date(Date.UTC(2026, 10, 10 - i)) }))
    const seen: string[] = []
    await run(dated, {}, { maxLookups: 3, lookup: async (slug: string) => (seen.push(slug), { state: 'open' }) })
    expect(seen.sort()).toEqual(['slug-3', 'slug-4', 'slug-5'])
  })

  it('stops at the first lookup refused for the daily quota and expires nothing', async () => {
    let calls = 0
    const r = await run(many, {}, {
      concurrency: 1,
      lookup: async (slug: string): Promise<Lookup> => {
        calls++
        if (slug === 'slug-0') return { state: 'closed', closedAt: 'x' }
        return { state: 'error', quota: true, message: 'rate limited for 40000s' }
      },
    })
    expect(calls).toBe(2)
    expect(r.status).toBe('skipped')
    expect(r.reason).toMatch(/daily quota/)
    expect(expireJobsByIds).not.toHaveBeenCalled()
  })

  it('keeps a job reported closed when the confirming search fails (unknown is never "closed")', async () => {
    const r = await run(many, { 'slug-3': { state: 'closed', closedAt: 'x' } }, { stillListed: async () => null })
    expect(r.closed).toHaveLength(0)
    expect(expireJobsByIds).not.toHaveBeenCalled()
  })

  it('skips the whole run when too many lookups fail', async () => {
    const failing: Record<string, Lookup> = {}
    for (let i = 0; i < 5; i++) failing[`slug-${i}`] = { state: 'error', message: 'x' } // 25% > 5%
    failing['slug-9'] = { state: 'closed', closedAt: 'x' }
    const r = await run(many, failing)
    expect(r.status).toBe('skipped')
    expect(expireJobsByIds).not.toHaveBeenCalled()
  })

  it('aborts when the share to expire is implausibly large', async () => {
    const closed: Record<string, Lookup> = {}
    for (let i = 0; i < 10; i++) closed[`slug-${i}`] = { state: 'closed', closedAt: 'x' } // 50% > 40%
    const r = await run(many, closed)
    expect(r.status).toBe('aborted')
    expect(expireJobsByIds).not.toHaveBeenCalled()
  })

  it('looks up slugs for jobs imported before slugs were stored, saves them, and checks them', async () => {
    const saved: Array<[string, string]> = []
    const old = [job(1, null), job(2, null)]
    // First lookup (finding the slug) matches job-1 in the open search; the later "is it still listed?" check does not.
    let calls = 0
    const r = await run(old, { 'found-1': { state: 'closed', closedAt: 'x' } }, {
      resolve: async (_t: string, ext: string) => (ext === 'ext-1' && calls++ === 0 ? 'found-1' : null),
      saveSlug: async (id: string, slug: string) => void saved.push([id, slug]),
    })
    expect(saved).toEqual([['job-1', 'found-1']])
    expect(r.resolved).toBe(1)
    expect(r.unresolved).toBe(1) // job-2 has no slug and is simply not judged
    expect(r.closed.map((j) => j.id)).toEqual(['job-1'])
  })

  it('does not judge jobs it cannot identify at freehire', async () => {
    const r = await run([job(1, null)], {})
    expect(r.checked).toBe(0)
    expect(r.closed).toHaveLength(0)
  })
})

describe('time budget and progress', () => {
  beforeEach(() => expireJobsByIds.mockReset())
  const slow = (ms: number) => async () => {
    await new Promise((r) => setTimeout(r, ms))
    return { state: 'closed', closedAt: '2026-11-04T10:00:00Z' } as Lookup
  }

  it('stops when the budget is exceeded and expires nothing, even if jobs were reported closed', async () => {
    const active = Array.from({ length: 6 }, (_, i) => job(i + 1))
    const r = await checkClosedFreehireJobs({
      requestGapMs: 0,
      concurrency: 1,
      deadlineMs: 15,
      loadActive: async () => active,
      lookup: slow(10),
      resolve: async () => null,
      saveSlug: async () => {},
    })
    expect(r.status).toBe('skipped')
    expect(r.reason).toMatch(/time budget/)
    expect(r.expired).toBe(0)
    expect(expireJobsByIds).not.toHaveBeenCalled()
    expect(r.checked).toBe(6) // the whole list was due, but not all of it was looked at
  })

  it('reports progress so a stall is visible', async () => {
    const lines: string[] = []
    await run([job(1), job(2)], {}, { onProgress: (m: string) => lines.push(m) })
    expect(lines[0]).toMatch(/loaded 2 active freehire jobs/)
    expect(lines.some((l) => /checking 2 jobs/.test(l))).toBe(true)
    expect(lines.at(-1)).toMatch(/done: open 2/)
  })

  it('still runs normally with no budget', async () => {
    const r = await run([job(1), job(2), job(3), job(4), job(5)], { 'slug-1': { state: 'closed', closedAt: 'x' } }, { dryRun: true })
    expect(r.status).toBe('ok')
    expect(r.closed.map((j) => j.id)).toEqual(['job-1'])
  })
})

describe('keeping open jobs alive and upgrading truncated descriptions', () => {
  const full = `<p>${'Full description with the qualifications. '.repeat(40)}</p>`
  const preview = '<p>Short preview cut at about a thousand characters. The team are seeking an</p>'
  const fresh = { class: 'fresh', age_days: 3, fake_freshness: false }

  beforeEach(() => applyRefresh.mockReset())

  it('refreshes jobs freehire still lists as fresh, and replaces a truncated description with the full one', async () => {
    const active = [{ ...job(1), descriptionHtml: preview }, { ...job(2), descriptionHtml: full }]
    const r = await run(active, {
      'slug-1': { state: 'open', description: full, reality: fresh },
      'slug-2': { state: 'open', description: full, reality: fresh },
    })
    expect(applyRefresh).toHaveBeenCalledTimes(1)
    const arg = applyRefresh.mock.calls[0][0]
    expect(arg.keepAliveIds).toEqual(['job-1', 'job-2'])
    expect(arg.descriptions).toHaveLength(1) // job 2 already has the full text
    expect(arg.descriptions[0].id).toBe('job-1')
    expect(r).toMatchObject({ refreshed: 2, descriptionsUpgraded: 1, status: 'ok' })
  })

  it('marks open jobs that freehire says offer pay plus equity, so older jobs gain the filter field', async () => {
    await run([job(1), job(2), job(3)], {
      'slug-1': { state: 'open', reality: fresh, equity: 'salary_and_equity' },
      'slug-2': { state: 'open', reality: fresh, equity: 'not_stated' },
      'slug-3': { state: 'open', reality: fresh },
    })
    expect(applyRefresh.mock.calls[0][0].equityIds).toEqual(['job-1'])
  })

  it('marks open jobs freehire says a recruiter publishes, or that need a security clearance', async () => {
    await run([job(1), job(2), job(3)], {
      'slug-1': { state: 'open', reality: fresh, viaRecruiter: true },
      'slug-2': { state: 'open', reality: fresh, requiresClearance: true },
      'slug-3': { state: 'open', reality: fresh, viaRecruiter: false, requiresClearance: false },
    })
    expect(applyRefresh.mock.calls[0][0]).toMatchObject({ recruiterIds: ['job-1'], clearanceIds: ['job-2'] })
  })

  it('lets jobs freehire flags as re-stamped, or stale beyond 30 days, run into the 7-day expiry', async () => {
    const r = await run([job(1), job(2), job(3), job(4)], {
      'slug-1': { state: 'open', reality: { class: 'stale', age_days: 120, fake_freshness: true } },
      'slug-2': { state: 'open', reality: { class: 'stale', age_days: 45, fake_freshness: false } },
      'slug-3': { state: 'open', reality: { class: 'stale', age_days: 20, fake_freshness: false } },
      'slug-4': { state: 'open', reality: null },
    })
    expect(applyRefresh.mock.calls[0][0].keepAliveIds).toEqual(['job-3', 'job-4'])
    expect(r.refreshed).toBe(2)
  })

  it('does not refresh closed or unreadable jobs', async () => {
    await run([job(1), job(2)], { 'slug-1': { state: 'closed', closedAt: '2026-11-04T00:00:00Z' }, 'slug-2': { state: 'error', message: 'x' } })
    expect(applyRefresh.mock.calls[0][0].keepAliveIds).toEqual([])
  })

  it('writes nothing in a dry run', async () => {
    const r = await run([{ ...job(1), descriptionHtml: preview }], { 'slug-1': { state: 'open', description: full, reality: fresh } }, { dryRun: true })
    expect(applyRefresh).not.toHaveBeenCalled()
    expect(r).toMatchObject({ refreshed: 0, descriptionsUpgraded: 0 })
  })

  it('upgradedDescription only accepts a clearly fuller, clean text', () => {
    expect(upgradedDescription(preview, full)).toContain('Full description')
    expect(upgradedDescription(full, preview)).toBeNull()
    expect(upgradedDescription(preview, null)).toBeNull()
    expect(upgradedDescription(preview, '<p>Meet JobCopilot. Stop applying. ' + 'x'.repeat(600) + '</p>')).toBeNull()
  })
})

describe('closed check pacing', () => {
  it('stays under the free key\'s 300 a minute, and looks up no more than fits in the 30-minute step', () => {
    expect(60_000 / DEFAULT_REQUEST_GAP_MS).toBeGreaterThanOrEqual(250)
    expect(60_000 / DEFAULT_REQUEST_GAP_MS).toBeLessThanOrEqual(300)
    expect((MAX_LOOKUPS_PER_RUN * DEFAULT_REQUEST_GAP_MS) / 60_000).toBeLessThanOrEqual(26)
  })

  it('spaces request starts across all workers, however fast freehire answers', async () => {
    const starts: number[] = []
    await checkClosedFreehireJobs({
      dryRun: true,
      loadActive: async () => [1, 2, 3, 4, 5, 6].map((n) => job(n)),
      lookup: async () => {
        starts.push(Date.now())
        return { state: 'open', description: null, reality: null }
      },
      applyRefresh: async () => {},
      concurrency: 6,
      requestGapMs: 40,
    })
    expect(starts).toHaveLength(6)
    // Each start waits for its own slot, 40 ms after the one before, so the nth start comes at least n × 40 ms after the
    // first: never more requests in a stretch of time than the pace allows. Single gaps are not checked: on a busy
    // machine one timer can fire late and the next on time, so one gap is short (32 ms in CI on 2026-11-24) while the
    // pace holds. (2 ms slack: Date.now() is whole milliseconds and Node can fire a timer about 1 ms early.)
    starts.forEach((t, i) => expect(t - starts[0]).toBeGreaterThanOrEqual(i * 40 - 2))
  })
})
