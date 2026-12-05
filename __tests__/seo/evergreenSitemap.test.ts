import {
  __resetEvergreenSitemapCacheForTests,
  collectEvergreenEntries,
  collectPseoBatchEntries,
  collectSalaryLocationBatchEntries,
} from '../../lib/seo/evergreenSitemap'
import { __clearMemoForTests } from '../../lib/cache/memo'

const aggregate = jest.fn()
const groupBy = jest.fn()
// The saved pSEO list (SiteConfig). Empty unless a test stores one.
let storedList: string | null = null
const upsert = jest.fn(async (a: { update: { value: string } }) => {
  storedList = a.update.value
})

jest.mock('../../lib/prisma', () => ({
  prisma: {
    job: { aggregate: (...a: unknown[]) => aggregate(...a), groupBy: (...a: unknown[]) => groupBy(...a) },
    siteConfig: {
      findUnique: async () => (storedList ? { value: storedList } : null),
      upsert: (a: { update: { value: string } }) => upsert(a),
    },
  },
}))
jest.mock('../../lib/jobs/queryJobs', () => ({
  buildWhere: (input: {
    roleSlugs?: string[]
    remoteOnly?: boolean
    skillSlugs?: string[]
    citySlug?: string
    experienceLevel?: string
    countryCode?: string
  }) => ({
    kind: input.remoteOnly ? 'remote' : 'jobs',
    country: input.countryCode,
    role: input.roleSlugs?.[0],
    skill: input.skillSlugs?.[0],
    city: input.citySlug,
    level: input.experienceLevel,
  }),
  buildHighSalaryEligibilityWhere: () => ({}),
  buildGlobalExclusionsWhere: () => ({}),
}))

// The four-day-week hub asks 4dayweek.io for its list; tests never reach the network.
jest.mock('../../lib/jobs/fourDayWeek', () => ({
  ...jest.requireActual('../../lib/jobs/fourDayWeek'),
  loadFourDayWeekListings: () => Promise.reject(new Error('offline in tests')),
}))

const LATEST = new Date('2026-11-04T10:00:00.000Z')
const ROLE_LATEST = new Date('2026-11-03T08:00:00.000Z')

type Pseo = {
  skills?: Record<string, number>
  cities?: Record<string, number>
  levels?: Record<string, number>
  combos?: Record<string, number> // `${role}/${skill|city}`
  roleGroups?: Array<{ roleSlug: string | null; count: number }>
  /** Salary listings by role and city (the grouped query of salaryLocationPagesForCountry); country defaults to ES. */
  salaryGroups?: Array<{ roleSlug: string | null; citySlug: string | null; count: number; latest?: Date; country?: string }>
}

/** counts[role] = { jobs, salary, remote }; pseo = counts for the skill / city / level / role x skill pages */
function mockDb(counts: Record<string, { jobs: number; salary: number; remote: number }>, pseo: Pseo = {}) {
  groupBy.mockImplementation(async ({ by, where }: { by: string[]; where: { country?: string } }) =>
    by.includes('countryCode')
      ? [...new Set((pseo.salaryGroups ?? []).map((g) => g.country ?? 'ES'))].map((cc) => ({
          countryCode: cc,
          _count: { _all: (pseo.salaryGroups ?? []).filter((g) => (g.country ?? 'ES') === cc).reduce((n, g) => n + g.count, 0) },
        }))
      : by.includes('citySlug')
      ? (pseo.salaryGroups ?? []).filter((g) => (g.country ?? 'ES') === where.country).map((g) => ({
          roleSlug: g.roleSlug,
          citySlug: g.citySlug,
          _count: { _all: g.count },
          _max: { createdAt: g.latest ?? ROLE_LATEST },
        }))
      : (pseo.roleGroups ?? []).map((g) => ({ roleSlug: g.roleSlug, _count: { _all: g.count }, _max: { createdAt: ROLE_LATEST } })),
  )
  aggregate.mockImplementation(async ({ where, _count }: { where: any; _count?: unknown }) => {
    if (!_count) return { _max: { createdAt: LATEST } } // newest job overall
    if (where.skill || where.city || where.level) {
      const n = where.role
        ? (pseo.combos?.[`${where.role}/${where.skill ?? where.city}`] ?? 0)
        : (pseo.skills?.[where.skill] ?? pseo.cities?.[where.city] ?? pseo.levels?.[where.level] ?? 0)
      return { _count: { _all: n }, _max: { createdAt: n > 0 ? ROLE_LATEST : null } }
    }
    const role = where.role ?? where.roleSlug
    const c = counts[role] ?? { jobs: 0, salary: 0, remote: 0 }
    const n = where.kind === 'remote' ? c.remote : where.kind === 'jobs' ? c.jobs : c.salary
    return { _count: { _all: n }, _max: { createdAt: n > 0 ? ROLE_LATEST : null } }
  })
}

const paths = (entries: Array<{ path: string }>) => entries.map((e) => e.path)

describe('collectEvergreenEntries (phase 1)', () => {
  beforeEach(() => {
    __resetEvergreenSitemapCacheForTests()
    aggregate.mockReset()
    groupBy.mockReset()
    process.env.INDEXING_PHASE = '1'
    delete process.env.SEO_INDEXATION_PHASE
  })

  it('lists the pillars with the newest job update as lastmod', async () => {
    mockDb({})
    const entries = await collectEvergreenEntries(1)
    expect(paths(entries)).toEqual(expect.arrayContaining(['/', '/jobs', '/salary', '/companies', '/remote']))
    for (const e of entries.filter((x) => ['/', '/jobs'].includes(x.path))) {
      expect(e.lastmod).toEqual(LATEST)
    }
  })

  it('applies each page type’s own indexability threshold', async () => {
    mockDb({
      'software-engineer': { jobs: 3, salary: 1, remote: 5 }, // exactly at every threshold
      'data-engineer': { jobs: 2, salary: 0, remote: 4 }, // just below every threshold
    })
    const p = paths(await collectEvergreenEntries(1))
    expect(p).toEqual(expect.arrayContaining(['/jobs/software-engineer', '/salary/software-engineer', '/remote/software-engineer']))
    expect(p).not.toContain('/jobs/data-engineer')
    expect(p).not.toContain('/salary/data-engineer')
    expect(p).not.toContain('/remote/data-engineer')
  })

  it('never lists roles outside the phase 1 allowlist', async () => {
    mockDb({ 'account-executive': { jobs: 50, salary: 50, remote: 50 } })
    expect(paths(await collectEvergreenEntries(1)).some((x) => x.includes('account-executive'))).toBe(false)
  })

  it('uses the newest job update behind a page as its lastmod, not the request time', async () => {
    mockDb({ 'software-engineer': { jobs: 5, salary: 5, remote: 5 } })
    const e = (await collectEvergreenEntries(1)).find((x) => x.path === '/jobs/software-engineer')
    expect(e?.lastmod).toEqual(ROLE_LATEST)
  })

  it('includes the blog hub and posts while the blog family is not advertised', async () => {
    mockDb({})
    const p = paths(await collectEvergreenEntries(1))
    expect(p).toContain('/blog')
    expect(p.some((x) => x.startsWith('/blog/'))).toBe(true)
  })

  it('degrades to pillars without lastmod when the database is unreachable, and does not cache that', async () => {
    aggregate.mockRejectedValue(new Error('db down'))
    const down = await collectEvergreenEntries(1)
    expect(down.filter((e) => e.path.startsWith('/jobs/') || e.path.startsWith('/salary/'))).toHaveLength(0)
    expect(down.find((e) => e.path === '/')?.lastmod).toBeNull()

    mockDb({ 'software-engineer': { jobs: 5, salary: 5, remote: 5 } })
    const up = await collectEvergreenEntries(2) // 1 ms later: would still be cached if the failure had been cached
    expect(paths(up)).toContain('/jobs/software-engineer')
  })

  it('caches a complete result for an hour', async () => {
    mockDb({ 'software-engineer': { jobs: 5, salary: 5, remote: 5 } })
    await collectEvergreenEntries(1_000)
    const calls = aggregate.mock.calls.length
    await collectEvergreenEntries(1_000 + 59 * 60 * 1000)
    expect(aggregate.mock.calls.length).toBe(calls)
    await collectEvergreenEntries(1_000 + 61 * 60 * 1000)
    expect(aggregate.mock.calls.length).toBeGreaterThan(calls)
  })
})

describe('salary pages by country and city, by released batch', () => {
  beforeEach(() => {
    __resetEvergreenSitemapCacheForTests()
    __clearMemoForTests()
    aggregate.mockReset()
    groupBy.mockReset()
    process.env.INDEXING_PHASE = '1'
    delete process.env.SEO_INDEXATION_PHASE
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
    delete process.env.SALARY_LOCATION_BATCH_SCHEDULE
  })
  afterAll(() => {
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
  })

  const NEWER = new Date('2026-12-04T09:00:00.000Z')
  const batchPaths = async (n: number) => paths(await collectSalaryLocationBatchEntries(n))

  it('batch 1 lists Spain: a country page and its city pages once each has 5 listings, for any canonical role', async () => {
    mockDb({}, {
      salaryGroups: [
        { roleSlug: 'seo-manager', citySlug: 'madrid', count: 4, latest: NEWER },
        { roleSlug: 'seo-manager', citySlug: 'barcelona', count: 2 },
        { roleSlug: 'software-engineer', citySlug: 'madrid', count: 3 },
        // Counted for /salary/software-engineer like the page does (roleSlug containing the role).
        { roleSlug: 'senior-software-engineer', citySlug: 'madrid', count: 2 },
        { roleSlug: 'software-engineer', citySlug: null, count: 1 },
      ],
    })
    const p = await batchPaths(1)
    expect(p).toContain('/salary/seo-manager/spain') // 6 listings; not a phase-1 role
    expect(p).not.toContain('/salary/seo-manager/spain/madrid') // 4
    expect(p).not.toContain('/salary/seo-manager/spain/barcelona') // 2
    expect(p).toContain('/salary/software-engineer/spain') // 6
    expect(p).toContain('/salary/software-engineer/spain/madrid') // 5
    const seo = (await collectSalaryLocationBatchEntries(1)).find((e) => e.path === '/salary/seo-manager/spain')
    expect(seo?.lastmod).toEqual(NEWER) // the newest of its own listings, so the entry moves when one is added
  })

  it('lists nothing below 5 listings, never a non-canonical role, an id or an uncurated spelling as a city', async () => {
    mockDb({}, {
      salaryGroups: [
        { roleSlug: 'seo-manager', citySlug: 'madrid', count: 4 },
        { roleSlug: 'chief-vibes-officer', citySlug: 'madrid', count: 50 },
        { roleSlug: 'data-engineer', citySlug: '9c26369c-d400-4eb7-a9b3-ab8f6469f9e8', count: 5 },
        { roleSlug: 'data-engineer', citySlug: 'madrid-area', count: 5 },
        { roleSlug: 'other', citySlug: 'madrid', count: 9 },
      ],
    })
    const p = await batchPaths(1)
    expect(p).not.toContain('/salary/seo-manager/spain')
    expect(p.some((x) => x.includes('chief-vibes-officer'))).toBe(false)
    expect(p).toContain('/salary/data-engineer/spain')
    expect(p.some((x) => x.includes('9c26369c') || x.includes('madrid-area'))).toBe(false)
    expect(p.some((x) => x.startsWith('/salary/other/'))).toBe(false) // the catch-all role
  })

  it('serves a later batch only once it is released, and each batch only its own pages', async () => {
    mockDb({}, {
      salaryGroups: [
        { roleSlug: 'data-engineer', citySlug: 'london', count: 5, country: 'GB' },
        { roleSlug: 'data-engineer', citySlug: 'new-york', count: 5, country: 'US' },
      ],
    })
    expect(await batchPaths(2)).toEqual([]) // default: only batch 1 is released
    expect(await batchPaths(4)).toEqual([])
    process.env.SALARY_LOCATION_RELEASED_BATCH = '6'
    __clearMemoForTests()
    // Country pages and the country hub; its cities come in 5.
    expect(await batchPaths(2)).toEqual(['/salary/data-engineer/united-kingdom', '/salary/country/united-kingdom'])
    expect(await batchPaths(4)).toEqual(['/salary/data-engineer/united-states', '/salary/country/united-states'])
    expect(await batchPaths(5)).toEqual(['/salary/data-engineer/united-kingdom/london', '/salary/city/london'])
    expect(await batchPaths(6)).toEqual(['/salary/data-engineer/united-states/new-york', '/salary/city/new-york'])
    expect(await batchPaths(99)).toEqual([])
  })

  it('releases every other country in batches 7 (country pages and hub) and 8 (curated cities), by its English name', async () => {
    mockDb({}, {
      salaryGroups: [
        { roleSlug: 'data-engineer', citySlug: 'bangalore', count: 5, country: 'IN' },
        { roleSlug: 'data-engineer', citySlug: 'pune', count: 5, country: 'IN' }, // not curated
        { roleSlug: 'data-engineer', citySlug: 'warsaw', count: 2, country: 'PL' },
        { roleSlug: 'data-engineer', citySlug: 'london', count: 5, country: 'GB' }, // named in batch 2: never in 7
      ],
    })
    process.env.SALARY_LOCATION_RELEASED_BATCH = '6'
    __clearMemoForTests()
    expect(await batchPaths(7)).toEqual([]) // not released
    process.env.SALARY_LOCATION_RELEASED_BATCH = '8'
    __clearMemoForTests()
    expect(await batchPaths(7)).toEqual(['/salary/data-engineer/india', '/salary/country/india']) // Poland: 2 listings
    expect(await batchPaths(8)).toEqual(['/salary/data-engineer/india/bangalore', '/salary/city/bangalore'])
  })

  it('lists a curated city hub with its city pages once the city has 5 listings over every role', async () => {
    mockDb({}, {
      salaryGroups: [
        { roleSlug: 'software-engineer', citySlug: 'madrid', count: 2, latest: NEWER },
        { roleSlug: 'data-engineer', citySlug: 'madrid', count: 2 },
        { roleSlug: 'other', citySlug: 'madrid', count: 1 }, // counts toward the hub, as the hub page counts it
        { roleSlug: 'data-engineer', citySlug: 'barcelona', count: 4 },
        { roleSlug: 'data-engineer', citySlug: 'madrid-area', count: 9 }, // not curated: no hub
        { roleSlug: 'data-engineer', citySlug: 'london', count: 9, country: 'GB' },
      ],
    })
    const entries = await collectSalaryLocationBatchEntries(1)
    const p = paths(entries)
    expect(p).toContain('/salary/city/madrid')
    expect(entries.find((e) => e.path === '/salary/city/madrid')?.lastmod).toEqual(NEWER)
    expect(p).not.toContain('/salary/city/barcelona') // 4
    expect(p).not.toContain('/salary/city/madrid-area')
    expect(p).not.toContain('/salary/city/london') // its country's city batch is 5
    process.env.SALARY_LOCATION_RELEASED_BATCH = '6'
    __clearMemoForTests()
    expect(await batchPaths(2)).not.toContain('/salary/city/london') // country batch: no hubs
    expect(await batchPaths(5)).toContain('/salary/city/london')
  })

  it('keeps salary pages out of the hubs sitemap (each batch has its own file)', async () => {
    mockDb({}, { salaryGroups: [{ roleSlug: 'data-engineer', citySlug: 'madrid', count: 5 }] })
    expect(paths(await collectEvergreenEntries(1)).some((x) => /^\/salary\/[^/]+\/./.test(x))).toBe(false)
  })
})

describe('collectPseoBatchEntries (phase 1)', () => {
  beforeEach(() => {
    __resetEvergreenSitemapCacheForTests()
    storedList = null
    upsert.mockClear()
    aggregate.mockReset()
    groupBy.mockReset()
    process.env.INDEXING_PHASE = '1'
    delete process.env.SEO_INDEXATION_PHASE
    delete process.env.PSEO_UNLOCK
    delete process.env.PSEO_HUB_MIN_JOBS
    delete process.env.PSEO_ROLE_MIN_JOBS
    delete process.env.PSEO_BATCH_SCHEDULE
    process.env.PSEO_RELEASED_BATCH = '4'
  })
  afterAll(() => {
    delete process.env.PSEO_RELEASED_BATCH
  })

  const batchPaths = async (n: number) => paths(await collectPseoBatchEntries(n, 1))

  it('puts hubs in their batch and applies the 25-job floor', async () => {
    mockDb({}, {
      skills: { python: 279, rust: 24, kubernetes: 25, nextjs: 30 },
      cities: { 'new-york': 135, seattle: 24, denver: 40 },
      levels: { senior: 708, entry: 4, mid: 90 },
    })
    const b1 = await batchPaths(1)
    expect(b1).toEqual(expect.arrayContaining(['/jobs/skills/python', '/jobs/skills/kubernetes', '/jobs/city/new-york', '/jobs/level/senior']))
    expect(b1).not.toContain('/jobs/skills/rust') // below the floor
    expect(b1).not.toContain('/jobs/skills/nextjs') // batch 2
    const b2 = await batchPaths(2)
    expect(b2).toEqual(expect.arrayContaining(['/jobs/skills/nextjs', '/jobs/city/denver', '/jobs/level/mid']))
    expect(b2).not.toContain('/jobs/skills/python')
    expect(b2).not.toContain('/jobs/city/seattle')
    expect(b2).not.toContain('/jobs/level/entry')
  })

  it('lists tier-1 roles outside the phase 1 list from 10 jobs, counting roleSlug equal or containing', async () => {
    mockDb({}, {
      roleGroups: [
        { roleSlug: 'senior-software-engineer', count: 8 },
        { roleSlug: 'senior-software-engineer-ii', count: 4 }, // contains the role: counted too (12)
        { roleSlug: 'staff-software-engineer', count: 9 },
        { roleSlug: null, count: 500 },
      ],
    })
    expect(await batchPaths(1)).toContain('/jobs/senior-software-engineer')
    expect((await batchPaths(2)).concat(await batchPaths(1))).not.toContain('/jobs/staff-software-engineer')
  })

  it('lists combos from 10 jobs: priority roles over batch 1 skills in batch 3, the rest in batch 4', async () => {
    mockDb({}, {
      skills: { python: 279, rust: 3, nextjs: 40 },
      cities: { 'new-york': 135 },
      combos: {
        'software-engineer/python': 13,
        'software-engineer/rust': 50, // rust hub is not unlocked, so its combos are never checked
        'backend-engineer/python': 9, // indexable (>= 5) but below the sitemap bar
        'software-engineer/new-york': 10,
        'data-engineer/new-york': 5,
        'product-manager/python': 12, // not a priority role: batch 4
        'software-engineer/nextjs': 11, // batch 2 skill: batch 4
      },
    })
    const b3 = await batchPaths(3)
    expect(b3).toEqual(expect.arrayContaining(['/jobs/software-engineer/skills/python', '/jobs/software-engineer/city/new-york']))
    expect(b3).not.toContain('/jobs/product-manager/skills/python')
    const b4 = await batchPaths(4)
    expect(b4).toEqual(expect.arrayContaining(['/jobs/product-manager/skills/python', '/jobs/software-engineer/skills/nextjs']))
    const all = [...b3, ...b4]
    expect(all).not.toContain('/jobs/backend-engineer/skills/python')
    expect(all).not.toContain('/jobs/software-engineer/skills/rust')
    expect(all).not.toContain('/jobs/data-engineer/city/new-york')
  })

  // Seen 2026-11-25: the first /sitemap-batch/1.xml after a deploy took over 60 s and Openship answered 504, because the
  // rebuild counted every batch (up to about 1,135 queries, mostly role x skill / city combos) with only batch 1 released.
  it('with batch 1 released, counts only batch 1 pages: no combos, no batch 2 hubs', async () => {
    process.env.PSEO_RELEASED_BATCH = '1'
    mockDb({}, { skills: { python: 279, nextjs: 40 }, cities: { 'new-york': 135 }, levels: { senior: 708 } })
    expect(await batchPaths(1)).toEqual(expect.arrayContaining(['/jobs/skills/python', '/jobs/city/new-york', '/jobs/level/senior']))
    const wheres = aggregate.mock.calls.map(([args]) => args.where)
    expect(wheres.some((w) => w.role)).toBe(false)
    expect(wheres.some((w) => w.skill === 'nextjs')).toBe(false)
    expect(aggregate.mock.calls.length).toBeLessThanOrEqual(17) // 10 skills, 6 cities, 1 level
  })

  it('rebuilds at once when a further batch is released, instead of serving the shorter list for an hour', async () => {
    process.env.PSEO_RELEASED_BATCH = '1'
    mockDb({}, { skills: { python: 279, nextjs: 40 } })
    expect(await batchPaths(1)).toContain('/jobs/skills/python')
    process.env.PSEO_RELEASED_BATCH = '2'
    expect(await batchPaths(2)).toContain('/jobs/skills/nextjs')
  })

  it('returns nothing for a batch that has not been released', async () => {
    process.env.PSEO_RELEASED_BATCH = '1'
    mockDb({}, { skills: { python: 279, nextjs: 40 } })
    expect(await batchPaths(1)).toContain('/jobs/skills/python')
    expect(await batchPaths(2)).toEqual([])
    expect(await batchPaths(3)).toEqual([])
  })

  describe('cache after a restart and when it expires', () => {
    const TTL = 60 * 60 * 1000
    const flush = () => new Promise((resolve) => setImmediate(resolve))

    it('runs one rebuild for requests that arrive together', async () => {
      mockDb({}, { skills: { python: 279 } })
      await collectPseoBatchEntries(1, 1)
      const oneRebuild = aggregate.mock.calls.length

      __resetEvergreenSitemapCacheForTests()
      storedList = null // a first deploy: nothing saved yet
      aggregate.mockClear()
      const results = await Promise.all([1, 1, 1].map((n) => collectPseoBatchEntries(n, 1)))
      expect(aggregate.mock.calls.length).toBe(oneRebuild)
      results.forEach((r) => expect(paths(r)).toContain('/jobs/skills/python'))
    })

    it('serves the expired list at once and swaps in the new one once the rebuild finishes', async () => {
      mockDb({}, { skills: { python: 279 } })
      expect(paths(await collectPseoBatchEntries(1, 1))).toContain('/jobs/skills/python')

      mockDb({}, { skills: { python: 279, typescript: 300 } })
      expect(paths(await collectPseoBatchEntries(1, 2 + TTL))).not.toContain('/jobs/skills/typescript')
      await flush()
      expect(paths(await collectPseoBatchEntries(1, 3 + TTL))).toContain('/jobs/skills/typescript')
    })

    it('keeps serving the expired list when the rebuild fails, and tries again on the next request', async () => {
      mockDb({}, { skills: { python: 279 } })
      await collectPseoBatchEntries(1, 1)

      aggregate.mockReset()
      aggregate.mockRejectedValue(new Error('db down'))
      expect(paths(await collectPseoBatchEntries(1, 2 + TTL))).toContain('/jobs/skills/python')
      await flush()

      mockDb({}, { skills: { python: 279, typescript: 300 } })
      await collectPseoBatchEntries(1, 3 + TTL)
      await flush()
      expect(paths(await collectPseoBatchEntries(1, 4 + TTL))).toContain('/jobs/skills/typescript')
    })

    it('saves a finished list, and after a restart serves it at once while it rebuilds behind the request', async () => {
      mockDb({}, { skills: { python: 279 } })
      await collectPseoBatchEntries(1, 1)
      await flush()
      expect(upsert).toHaveBeenCalledTimes(1)
      expect(JSON.parse(storedList as string).entries.map((e: { path: string }) => e.path)).toContain('/jobs/skills/python')

      // A restart: memory is empty, the database counts would now give a different list but take a while.
      __resetEvergreenSitemapCacheForTests()
      let finish: () => void = () => {}
      const slow = new Promise<void>((resolve) => (finish = resolve))
      aggregate.mockReset()
      aggregate.mockImplementation(async () => {
        await slow
        return { _count: { _all: 300 }, _max: { createdAt: new Date('2026-11-04T10:00:00Z') } }
      })
      // Answered from the saved list without waiting for the counts (the rebuild is still blocked on `slow`).
      expect(paths(await collectPseoBatchEntries(1, 2))).toContain('/jobs/skills/python')
      expect(aggregate).toHaveBeenCalled() // the rebuild started
      finish()
    })

    it('ignores a saved list built for another released batch', async () => {
      storedList = JSON.stringify({ at: 1, released: 2, entries: [{ path: '/jobs/skills/old-saved', lastmod: null }] })
      mockDb({}, { skills: { python: 279 } })
      const got = paths(await collectPseoBatchEntries(1, 1))
      expect(got).not.toContain('/jobs/skills/old-saved')
      expect(got).toContain('/jobs/skills/python')
    })

    it('still fails the first request after a restart when the database is down, and does not cache that', async () => {
      aggregate.mockRejectedValue(new Error('db down'))
      await expect(collectPseoBatchEntries(1, 1)).rejects.toThrow('db down')

      mockDb({}, { skills: { python: 279 } })
      expect(paths(await collectPseoBatchEntries(1, 2))).toContain('/jobs/skills/python')
    })
  })

  it('adds nothing when PSEO_UNLOCK=0', async () => {
    process.env.PSEO_UNLOCK = '0'
    mockDb({}, { skills: { python: 279 }, cities: { 'new-york': 135 }, levels: { senior: 708 } })
    expect(await batchPaths(1)).toEqual([])
  })

  it('leaves the hubs to their own sitemap families in phase 2', async () => {
    process.env.INDEXING_PHASE = '2'
    mockDb({}, { skills: { python: 279 }, cities: { 'new-york': 135 }, levels: { senior: 708 } })
    const b1 = await batchPaths(1)
    expect(b1).not.toContain('/jobs/skills/python')
    expect(b1).not.toContain('/jobs/city/new-york')
    expect(b1).not.toContain('/jobs/level/senior')
  })

  it('never puts pSEO pages in the hubs sitemap', async () => {
    mockDb({}, { skills: { python: 279 } })
    expect(paths(await collectEvergreenEntries(1)).some((x) => x.startsWith('/jobs/skills/'))).toBe(false)
  })
})
