const findFirst = jest.fn()
const update = jest.fn()
jest.mock('../../lib/prisma', () => ({
  prisma: { job: { findFirst: (...a: unknown[]) => findFirst(...a), findMany: async () => [], findUnique: async () => null, update: (...a: unknown[]) => update(...a) } },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))

import { ingestJob } from '../../lib/ingest/index'
import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import type { ScrapedJobInput } from '../../lib/ingest/types'

// Two freehire records of one posting (Clifford Chance, "New York M&A Associate Attorney", 2026-11-30) share an apply
// link. The self-heal keeps one live and expires the other; the next sync refreshed the expired copy and set
// isExpired back to false, so the Data Quality Guard found the pair again (377 copies re-expired that morning).
const SOURCE = 'board:freehire'
const LINK = 'https://jobs.smartrecruiters.com/CliffordChance/744000163524460-new-york-m-a-associate-attorney-'

const input = (over: Partial<ScrapedJobInput> = {}): ScrapedJobInput =>
  ({ externalId: '2', title: 'M&A Associate Attorney', source: SOURCE, rawCompanyName: 'Clifford Chance', resolvedCompany: { id: 'c1', name: 'Clifford Chance' }, url: LINK, applyUrl: LINK, ...over }) as ScrapedJobInput
const stored = (over: Record<string, unknown> = {}) => ({
  id: 'board:freehire:2',
  title: 'M&A Associate Attorney',
  company: 'Clifford Chance',
  companyId: 'c1',
  source: SOURCE,
  sourcePriority: getSourcePriority(SOURCE),
  dedupeKey: 'k',
  url: LINK,
  applyUrl: LINK,
  isExpired: true,
  countryCode: 'US',
  postedAt: new Date('2026-11-25T00:00:00Z'),
  ...over,
})

beforeEach(() => {
  findFirst.mockReset()
  update.mockClear()
})

describe('a duplicate the self-heal expired is not revived by the next sync', () => {
  it('stays expired while a live job of the company has the same apply link', async () => {
    findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce({ id: 'board:freehire:1' })
    const result = await ingestJob(input())
    expect(result).toMatchObject({ status: 'skipped', reason: 'duplicate-apply-url' })
    expect(update).not.toHaveBeenCalled()
    expect(findFirst.mock.calls[1][0].where).toEqual({ isExpired: false, applyUrl: LINK, id: { not: 'board:freehire:2' } })
  })

  // freehire files re-posts under made-up companies, so the live copy the self-heal kept is often another company's row.
  // The check looked only within the company, so each full sync revived these copies and the self-heal expired them
  // again: 62 at the end of the 2026-12-09 03:47 sync, 24 live at that morning's quality snapshot. Names illustrative.
  it("stays expired while another company's live job has the same apply link", async () => {
    const live = { id: 'ats:greenhouse:8443252', companyId: 'airbnb' }
    findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if (!('isExpired' in where)) return stored({ companyId: 'freehire-made-up' })
      const scope = where.companyId as { in?: string[] } | undefined
      return !scope || scope.in?.includes(live.companyId) ? live : null
    })
    const result = await ingestJob(input({ resolvedCompany: { id: 'freehire-made-up', name: 'Airbnb' } } as Partial<ScrapedJobInput>))
    expect(result).toMatchObject({ status: 'skipped', reason: 'duplicate-apply-url' })
    expect(update).not.toHaveBeenCalled()
  })

  it('is revived when no live job has that link', async () => {
    findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(null)
    const result = await ingestJob(input())
    expect(result.status).toBe('updated')
    expect(update.mock.calls[0][0].data.isExpired).toBe(false)
  })

  it('a live job is refreshed without the lookup', async () => {
    findFirst.mockResolvedValueOnce(stored({ isExpired: false }))
    const result = await ingestJob(input())
    expect(result.status).toBe('updated')
    expect(findFirst).toHaveBeenCalledTimes(1)
  })
})
