const findFirst = jest.fn()
const update = jest.fn()
jest.mock('../../lib/prisma', () => ({
  prisma: { job: { findFirst: (...a: unknown[]) => findFirst(...a), findMany: async () => [], findUnique: async () => null, update: (...a: unknown[]) => update(...a) } },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))

import { ingestJob } from '../../lib/ingest/index'
import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import type { ScrapedJobInput } from '../../lib/ingest/types'

// A freehire job whose posting lives on an aggregator (dice.com here; himalayas.app, builtin.com and wellfound.com too).
// Self-heal (scripts/remediate-data-quality.ts) clears such a link to null. The next sync refreshed the job, put the
// aggregator link in the update, cleaned it to null, compared that with the stored null, and so left the aggregator
// link in the update: 281 were written back between two self-heal runs on 2026-11-29 (Data Quality Guard failures on
// 2026-11-23, 11-26 and 11-28).
const SOURCE = 'board:freehire'
const AGGREGATOR = 'https://www.dice.com/job-detail/5dd63461-dab9-433a-9bf0-643b8bb2988c'
const EMPLOYER = 'https://boards.greenhouse.io/acme/jobs/123'

const input = (over: Partial<ScrapedJobInput>): ScrapedJobInput =>
  ({ externalId: '1', title: 'Engineer', source: SOURCE, rawCompanyName: 'Acme', resolvedCompany: { id: 'c1', name: 'Acme' }, ...over }) as ScrapedJobInput
const stored = (over: Record<string, unknown> = {}) => ({
  id: 'board:freehire:1',
  title: 'Engineer',
  company: 'Acme',
  companyId: 'c1',
  source: SOURCE,
  sourcePriority: getSourcePriority(SOURCE),
  dedupeKey: 'k',
  url: AGGREGATOR,
  applyUrl: null,
  countryCode: 'US',
  postedAt: new Date('2026-11-25T00:00:00Z'),
  ...over,
})

async function refresh(existing: Record<string, unknown>, over: Partial<ScrapedJobInput>) {
  findFirst.mockResolvedValueOnce(existing)
  update.mockClear()
  const result = await ingestJob(input(over))
  expect(result.status).toBe('updated')
  return update.mock.calls[0][0].data
}

describe('a cleared aggregator apply link is not written back on refresh', () => {
  it('a cleared link is still filled by an employer link', async () => {
    const data = await refresh(stored(), { url: EMPLOYER, applyUrl: EMPLOYER })
    expect(data.applyUrl).toBe(EMPLOYER)
  })

  it('a stored employer link is kept when the source sends only the aggregator link', async () => {
    const data = await refresh(stored({ applyUrl: EMPLOYER }), { url: AGGREGATOR, applyUrl: AGGREGATOR })
    // Left out of the update (unchanged) or written as the same link.
    expect([undefined, EMPLOYER]).toContain(data.applyUrl)
  })
})

// A job with no apply link we can show is not listed (owner's decision, 2026-12-04): neither created nor refreshed
// (a refresh would set isExpired back to false on one the self-heal expired).
describe('a job with no usable apply link', () => {
  it('is not refreshed when the source still sends only the aggregator link', async () => {
    for (const existing of [stored(), stored({ applyUrl: AGGREGATOR }), stored({ isExpired: true })]) {
      findFirst.mockResolvedValueOnce(existing)
      update.mockClear()
      const result = await ingestJob(input({ url: AGGREGATOR, applyUrl: AGGREGATOR }))
      expect(result).toMatchObject({ status: 'skipped', reason: 'no-apply-link' })
      expect(update).not.toHaveBeenCalled()
    }
  })

  it('is not created', async () => {
    findFirst.mockResolvedValue(null)
    const result = await ingestJob(input({ url: AGGREGATOR, applyUrl: AGGREGATOR }))
    findFirst.mockReset()
    expect(result).toMatchObject({ status: 'skipped', reason: 'no-apply-link' })
  })
})
