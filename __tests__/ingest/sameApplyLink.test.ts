// One posting imported twice: the employer's own applicant tracking system and freehire, which lists the same posting
// with its own id and often another title or place, so neither the dedupe key, the URL match (same source and title) nor
// the id found the stored copy, and a second live row was created. The self-heal then expired one of them (17 per full
// sync on 2026-12-01; 33 counted by the 2026-12-01 quality snapshot, e.g. two live jobs at
// https://job-boards.eu.greenhouse.io/veeamsoftware/jobs/5047459101). A live job of the same company with the same apply
// link is now the stored copy, and the usual source priority decides what happens to it.
const findFirst = jest.fn()
const findMany = jest.fn()
const findUnique = jest.fn()
const update = jest.fn()
const upsert = jest.fn()
jest.mock('../../lib/prisma', () => ({
  prisma: {
    job: {
      findFirst: (...a: unknown[]) => findFirst(...a),
      findMany: (...a: unknown[]) => findMany(...a),
      findUnique: (...a: unknown[]) => findUnique(...a),
      update: (...a: unknown[]) => update(...a),
      upsert: (...a: unknown[]) => upsert(...a),
    },
  },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))
jest.mock('../../lib/jobs/indexingNotifications', () => ({ notifyJobInsertedForIndexing: jest.fn() }))

import { ingestJob } from '../../lib/ingest/index'
import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import type { ScrapedJobInput } from '../../lib/ingest/types'

const ATS = 'ats:greenhouse'
const FREEHIRE = 'board:freehire'
const LINK = 'https://job-boards.eu.greenhouse.io/veeamsoftware/jobs/5047459101'

const input = (over: Partial<ScrapedJobInput> = {}): ScrapedJobInput =>
  ({
    externalId: 'veeam-solutions-architect-1',
    title: 'Senior Solutions Architect (Remote)',
    source: FREEHIRE,
    rawCompanyName: 'Veeam Software',
    url: LINK,
    applyUrl: LINK,
    locationText: 'Remote, United States',
    salaryMin: 150000,
    salaryMax: 190000,
    salaryCurrency: 'USD',
    resolvedCompany: { id: 'c1', name: 'Veeam Software' },
    ...over,
  }) as ScrapedJobInput

const live = (over: Record<string, unknown> = {}) => ({
  id: 'ats:greenhouse:5047459101',
  externalId: '5047459101',
  title: 'Senior Solutions Architect',
  company: 'Veeam Software',
  companyId: 'c1',
  source: ATS,
  sourcePriority: getSourcePriority(ATS),
  dedupeKey: 'c1::senior solutions architect::united states',
  url: LINK,
  applyUrl: LINK,
  isExpired: false,
  ...over,
})

/** The database: nothing matches by key, URL or id; `byLink` is the live job of the company that has the apply link. */
function database(byLink: Record<string, unknown> | null) {
  findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) =>
    args.where.applyUrl !== undefined && args.where.isExpired === false ? byLink : null,
  )
  findMany.mockResolvedValue([])
  findUnique.mockResolvedValue(null)
  upsert.mockResolvedValue({})
  update.mockResolvedValue({})
}

beforeEach(() => {
  for (const fn of [findFirst, findMany, findUnique, update, upsert]) fn.mockReset()
})

describe('a posting another source already imported, under the same apply link', () => {
  it('a job-board copy is not created next to the employer copy', async () => {
    database(live())
    const result = await ingestJob(input())
    expect(upsert).not.toHaveBeenCalled()
    expect(result.status).toBe('skipped')
    expect(result.jobId).toBe('ats:greenhouse:5047459101')
  })

  it("the employer's copy takes over a job-board copy instead of being created beside it", async () => {
    database(live({ id: 'board:freehire:veeam-1', externalId: 'veeam-1', source: FREEHIRE, sourcePriority: getSourcePriority(FREEHIRE) }))
    const result = await ingestJob(input({ source: ATS, externalId: '5047459101', title: 'Senior Solutions Architect' }))
    expect(upsert).not.toHaveBeenCalled()
    expect(result.status).toBe('upgraded')
    expect(result.jobId).toBe('board:freehire:veeam-1')
  })

  it('a posting with an apply link no live job has is still created', async () => {
    database(null)
    const result = await ingestJob(input())
    expect(upsert).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('created')
  })

  // Live, 2026-12-03 quality snapshot: freehire stores many re-posts under a made-up company ("event-management",
  // "data-business-intelligence"), so the same-company lookup above missed them. The posting id in the link finds the
  // employer's own copy through the (source, externalId) index, whatever company it is stored under.
  it("a job-board copy under another company record is matched by the posting id in its link", async () => {
    const link = 'https://job-boards.greenhouse.io/modernhealth/jobs/8950375002'
    const employerCopy = live({ id: 'ats:greenhouse:8950375002', externalId: '8950375002', companyId: 'modern-health', applyUrl: link, url: link })
    findFirst.mockResolvedValue(null)
    findMany.mockResolvedValue([])
    findUnique.mockImplementation(async (args: { where: { externalId_source?: { externalId: string; source: string } } }) => {
      const key = args.where.externalId_source
      return key && key.source === ATS && key.externalId === '8950375002' ? employerCopy : null
    })
    upsert.mockResolvedValue({})
    const result = await ingestJob(
      input({ externalId: 'data-business-intelligence-yZjY1_7575f409', url: link, applyUrl: link, resolvedCompany: { id: 'data-business-intelligence', name: 'Data & Business Intelligence' } }),
    )
    expect(upsert).not.toHaveBeenCalled()
    expect(result.status).toBe('skipped')
    expect(result.jobId).toBe('ats:greenhouse:8950375002')
  })

  it('an expired employer copy is not matched by its posting id (the job-board copy is created)', async () => {
    const link = 'https://jobs.ashbyhq.com/conveo/a2a11ccd-f802-4a7e-a480-f383d0e0f57f'
    findFirst.mockResolvedValue(null)
    findMany.mockResolvedValue([])
    findUnique.mockImplementation(async (args: { where: { externalId_source?: { source: string } } }) =>
      args.where.externalId_source?.source === 'ats:ashby' ? live({ id: 'ats:ashby:a2a11ccd', source: 'ats:ashby', isExpired: true }) : null,
    )
    upsert.mockResolvedValue({})
    const result = await ingestJob(input({ url: link, applyUrl: link }))
    expect(result.status).toBe('created')
  })
})

