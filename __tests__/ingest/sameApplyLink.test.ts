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

  // Live, 2026-12-08 quality snapshot (duplicate_apply_url, 9): the reverse order. freehire stored the posting first under a
  // made-up company, then the employer's own Ashby posting arrived (two live jobs at
  // https://jobs.ashbyhq.com/temporal/26508751-fe5e-41f3-b7a6-2b3612703f26); and Jobgether's one-per-city re-posts of one
  // Workday posting, each under another company record (5 live jobs at one relx.wd3.myworkdayjobs.com link).
  const ASHBY_LINK = 'https://jobs.ashbyhq.com/temporal/26508751-fe5e-41f3-b7a6-2b3612703f26'
  const freehireCopy = live({
    id: 'board:freehire:temporal-1',
    externalId: 'temporal-1',
    companyId: 'software-engineering',
    source: FREEHIRE,
    sourcePriority: getSourcePriority(FREEHIRE),
    url: ASHBY_LINK,
    applyUrl: ASHBY_LINK,
  })
  const ashbyPosting = (over: Partial<ScrapedJobInput> = {}) =>
    input({
      source: 'ats:ashby',
      externalId: '26508751-fe5e-41f3-b7a6-2b3612703f26',
      title: 'Senior Software Engineer',
      url: ASHBY_LINK,
      applyUrl: ASHBY_LINK,
      resolvedCompany: { id: 'temporal', name: 'Temporal' },
      ...over,
    })
  const cache = (copies: Array<[string, Record<string, unknown>]>) => ({
    byId: new Map(),
    byDedupeKey: new Map(),
    byTitleCompanySource: new Map(),
    identities: new Map(),
    applyUrls: new Set<string>(),
    liveLinkCopies: new Map(copies),
  })
  /** Only a lookup by link across companies (no companyId) finds `copy`. */
  function databaseAcrossCompanies(copy: Record<string, unknown> | null) {
    findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      args.where.applyUrl !== undefined && args.where.isExpired === false && args.where.companyId === undefined ? copy : null,
    )
    findMany.mockResolvedValue([])
    findUnique.mockResolvedValue(null)
    upsert.mockResolvedValue({})
    update.mockResolvedValue({})
  }

  it("the employer's posting takes over a job-board copy filed under another company", async () => {
    databaseAcrossCompanies(freehireCopy)
    const result = await ingestJob(ashbyPosting())
    expect(upsert).not.toHaveBeenCalled()
    expect(result.status).toBe('upgraded')
    expect(result.jobId).toBe('board:freehire:temporal-1')
  })

  it('the ATS sync finds that copy in its cache, without a query per posting', async () => {
    databaseAcrossCompanies(null)
    const result = await ingestJob(ashbyPosting({ existingJobCache: cache([[ASHBY_LINK, freehireCopy]]) as never }))
    expect(upsert).not.toHaveBeenCalled()
    expect(result.jobId).toBe('board:freehire:temporal-1')
    expect(findFirst.mock.calls.some(([a]) => a.where.applyUrl !== undefined && a.where.companyId === undefined)).toBe(false)
  })

  it('a link the cache has no copy of is created, without a query', async () => {
    databaseAcrossCompanies(freehireCopy)
    const result = await ingestJob(ashbyPosting({ existingJobCache: cache([]) as never }))
    expect(result.status).toBe('created')
    expect(findFirst.mock.calls.some(([a]) => a.where.applyUrl !== undefined && a.where.companyId === undefined)).toBe(false)
  })

  it('a re-post of the same link under another company record is not created beside it', async () => {
    const link = 'https://relx.wd3.myworkdayjobs.com/LexisNexisLegal/job/New-York/Legal-Engineer--Workflows-Specialist_R118465'
    databaseAcrossCompanies(live({ id: 'board:freehire:jobgether-ny', externalId: 'jobgether-ny', companyId: 'legal', source: FREEHIRE, url: link, applyUrl: link }))
    const result = await ingestJob(input({ externalId: 'jobgether-sf', url: link, applyUrl: link, resolvedCompany: { id: 'legal-tech', name: 'Legal Tech' } }))
    expect(upsert).not.toHaveBeenCalled()
    expect(result.jobId).toBe('board:freehire:jobgether-ny')
  })

  // Live, 2026-12-10 database audit (duplicate_apply_url): Formlabs re-posted "Manager, Paid Media" under a new Greenhouse
  // id (8456481). freehire stored the new posting first (04:34); the ATS scrape (06:30) then matched the new posting to the
  // old posting's row (8247045) by its title, before any link lookup, and wrote the new link onto it: two live jobs at
  // https://careers.formlabs.com/job/8456481/apply/?gh_jid=8456481 until the self-heal expired one. Tyson & Mendes and
  // Olsson the same day.
  it("a re-posted ATS job takes over the live copy that has its link, not the old posting's row", async () => {
    const newLink = 'https://careers.formlabs.com/job/8456481/apply/?gh_jid=8456481'
    const oldRow = live({ id: 'ats:greenhouse:8247045', externalId: '8247045', companyId: 'formlabs', applyUrl: 'https://careers.formlabs.com/job/8247045/apply/?gh_jid=8247045' })
    const copy = live({ id: 'board:freehire:formlabs-1', externalId: 'formlabs-1', companyId: 'formlabs', source: FREEHIRE, sourcePriority: getSourcePriority(FREEHIRE), url: newLink, applyUrl: newLink })
    findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if (args.where.dedupeKey !== undefined) return oldRow
      return args.where.applyUrl === newLink && args.where.isExpired === false ? copy : null
    })
    findMany.mockResolvedValue([])
    findUnique.mockResolvedValue(null)
    upsert.mockResolvedValue({})
    update.mockResolvedValue({})
    const result = await ingestJob(
      input({ source: ATS, externalId: '8456481', title: 'Manager, Paid Media', url: newLink, applyUrl: newLink, resolvedCompany: { id: 'formlabs', name: 'Formlabs' } }),
    )
    expect(result.jobId).toBe('board:freehire:formlabs-1')
    expect(result.status).toBe('upgraded')
    expect(update.mock.calls.some(([a]) => a.where?.id === 'ats:greenhouse:8247045')).toBe(false)
  })

  it('a key match is still used when no live job has the link', async () => {
    const oldRow = live({ id: 'ats:greenhouse:8247045', externalId: '8247045', companyId: 'formlabs' })
    findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => (args.where.dedupeKey !== undefined ? oldRow : null))
    findMany.mockResolvedValue([])
    findUnique.mockResolvedValue(null)
    update.mockResolvedValue({})
    const result = await ingestJob(input({ source: ATS, externalId: '8456481', resolvedCompany: { id: 'formlabs', name: 'Formlabs' } }))
    expect(result.jobId).toBe('ats:greenhouse:8247045')
  })
})
