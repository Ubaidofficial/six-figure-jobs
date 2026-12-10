const findFirst = jest.fn()
const update = jest.fn()
jest.mock('../../lib/prisma', () => ({
  prisma: { job: { findFirst: (...a: unknown[]) => findFirst(...a), findMany: async () => [], findUnique: async () => null, update: (...a: unknown[]) => update(...a) } },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))

import { ingestJob } from '../../lib/ingest/index'
import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import type { ScrapedJobInput } from '../../lib/ingest/types'

// Live, 2026-12-10 database audit (duplicate_apply_url): 37 different 4dayweek.io jobs (Kickstarter, Intesa Sanpaolo,
// Wonderlic …) all had the apply link https://4dayweek.aiapply.co/product/auto-apply/form, AIApply's auto-apply form,
// while their page link was each job's own 4dayweek.io page. freehire lists the same jobs with that form as their link; its
// refresh of the 4dayweek row took it as an employer link ("upgrading" from the board page), and the self-heal then
// expired all but one of the 37 as copies of each other, every day.
const PAGE = 'https://4dayweek.io/job/community-manager-at-kickstarter-7b'
const FORM = 'https://4dayweek.aiapply.co/product/auto-apply/form'

const stored = (over: Record<string, unknown> = {}) => ({
  id: 'board:4dayweek:01a1a233',
  externalId: '01a1a233',
  title: 'Community Manager',
  company: 'Kickstarter',
  companyId: 'kickstarter',
  source: 'board:4dayweek',
  sourcePriority: getSourcePriority('board:4dayweek'),
  dedupeKey: 'k',
  url: PAGE,
  applyUrl: PAGE,
  isExpired: false,
  ...over,
})
const input = (over: Partial<ScrapedJobInput> = {}): ScrapedJobInput =>
  ({
    externalId: '01a1a233',
    title: 'Community Manager',
    source: 'board:4dayweek',
    rawCompanyName: 'Kickstarter',
    resolvedCompany: { id: 'kickstarter', name: 'Kickstarter' },
    url: PAGE,
    applyUrl: PAGE,
    salaryMin: 120000,
    salaryMax: 140000,
    salaryCurrency: 'USD',
    ...over,
  }) as ScrapedJobInput

const written = () => update.mock.calls.map(([a]) => a.data?.applyUrl).filter((v) => v !== undefined)

beforeEach(() => {
  findFirst.mockReset()
  update.mockReset()
  update.mockResolvedValue({})
})

describe("AIApply's auto-apply form is not a job's apply link", () => {
  it("freehire's copy does not put the form on the 4dayweek job", async () => {
    findFirst.mockImplementation(async (a: { where: Record<string, unknown> }) => (a.where.dedupeKey !== undefined ? stored() : null))
    await ingestJob(input({ source: 'board:freehire', externalId: 'kickstarter_7b', url: FORM, applyUrl: FORM }))
    expect(written()).not.toContain(FORM)
  })

  it('a 4dayweek job that has the form gets its own page back on the next sync', async () => {
    findFirst.mockImplementation(async (a: { where: Record<string, unknown> }) => (a.where.dedupeKey !== undefined ? stored({ applyUrl: FORM }) : null))
    await ingestJob(input())
    expect(written()).toEqual([PAGE])
  })
})
