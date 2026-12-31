// The ATS sync's per-posting lookups. Each posting the cache could not match cost two queries (its own row by
// (source, externalId), then a live job of the company with the same apply link) before the pay floor turned most of them
// away: about 49,000 of the 87,000 postings in the 2026-12-03 scrape, each query crossing from GitHub's runner to the
// database in Europe, and the run was cancelled at its 2-hour limit. The postings' own rows are now read in one query per
// company, and the company's apply links come from the rows already read, so those postings cost no query; a write in the
// run sends the lookups it touches back to the database.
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
jest.mock('../../lib/salary/payObservations', () => ({ recordPayObservation: jest.fn() }))

import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import { upsertJobsForCompanyFromAts } from '../../lib/jobs/ingestFromAts'

const SOURCE = 'ats:greenhouse'
const company = { id: 'c1', name: 'Acme', slug: 'acme', atsProvider: 'greenhouse' }
const link = (id: string) => `https://boards.greenhouse.io/acme/jobs/${id}`

const posting = (id: string, over: Record<string, unknown> = {}) => ({
  externalId: id,
  title: `Senior Software Engineer ${id}`,
  locationText: 'Austin, TX',
  url: link(id),
  salaryMin: 150000,
  salaryMax: 200000,
  salaryCurrency: 'USD',
  descriptionHtml: '<p>Build things.</p>',
  ...over,
})
const belowFloor = (id: string) => posting(id, { salaryMin: 50000, salaryMax: 60000 })

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id: `${SOURCE}:${id}`,
  externalId: id,
  title: `Senior Software Engineer ${id}`,
  company: 'Acme',
  companyId: 'c1',
  source: SOURCE,
  sourcePriority: getSourcePriority(SOURCE),
  dedupeKey: `stored-${id}`,
  url: link(id),
  applyUrl: link(id),
  isExpired: false,
  ...over,
})

/** The database: rows of the company (where.companyId) and rows by identity (where.source + where.externalId.in). */
function database(rows: Array<Record<string, any>>) {
  findMany.mockImplementation(async ({ where }: any) => {
    if (where?.companyId) return rows.filter((r) => r.companyId === where.companyId)
    if (where?.externalId?.in) return rows.filter((r) => r.source === where.source && where.externalId.in.includes(r.externalId))
    return []
  })
  findUnique.mockImplementation(async ({ where }: any) => {
    const key = where.externalId_source
    return rows.find((r) => key && r.source === key.source && r.externalId === key.externalId) ?? null
  })
  findFirst.mockImplementation(async ({ where }: any) =>
    rows.find((r) => r.companyId === where.companyId && r.applyUrl === where.applyUrl && r.isExpired === where.isExpired) ?? null,
  )
}

beforeEach(() => {
  for (const fn of [findFirst, findMany, findUnique, update, upsert]) fn.mockReset()
  update.mockResolvedValue({})
  upsert.mockResolvedValue({})
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('ATS sync lookups', () => {
  it('turns away new postings below the pay floor without a lookup query', async () => {
    database([row('kept')])

    const result = await upsertJobsForCompanyFromAts(company, [belowFloor('n1'), belowFloor('n2'), belowFloor('n3'), posting('kept')])

    expect(findUnique).not.toHaveBeenCalled()
    expect(findFirst).not.toHaveBeenCalled()
    expect(findMany).toHaveBeenCalledTimes(3) // the company's rows, the postings' own rows, and other companies' rows with their links
    expect(findMany.mock.calls[2][0].where).toMatchObject({ isExpired: false, NOT: { companyId: company.id } })
    expect(findMany.mock.calls[2][0].where.applyUrl.in).toHaveLength(4)
    expect(result.skipped).toBe(3)
    expect(result.updated).toBe(1)
  })

  it("finds a posting's own row stored under another company from the prefetched rows", async () => {
    database([row('moved', { companyId: 'c-old', company: 'Acme Old', dedupeKey: 'elsewhere', title: 'Staff Engineer' })])

    const result = await upsertJobsForCompanyFromAts(company, [posting('moved')])

    expect(findUnique).not.toHaveBeenCalled()
    expect(upsert).not.toHaveBeenCalled()
    expect(result.updated).toBe(1)
    expect(update.mock.calls[0][0].where).toEqual({ id: `${SOURCE}:moved` })
  })

  it('still asks the database when a company row holds the apply link', async () => {
    const copy = row('board-copy', { source: 'board:freehire', externalId: 'fh-1', sourcePriority: getSourcePriority('board:freehire'), dedupeKey: 'other', applyUrl: link('x1') })
    database([copy])

    const result = await upsertJobsForCompanyFromAts(company, [posting('x1')])

    // One lookup by apply link, then one check that no other row holds the title-and-place key the copy is given.
    expect(findFirst.mock.calls.filter(([a]: any) => a.where.applyUrl)).toHaveLength(1)
    expect(findFirst.mock.calls.filter(([a]: any) => a.where.dedupeKey)).toHaveLength(1)
    expect(findFirst).toHaveBeenCalledTimes(2)
    expect(upsert).not.toHaveBeenCalled()
    expect(result.updated).toBe(1) // the ATS posting takes over the board copy
    expect(update.mock.calls[0][0].where).toEqual({ id: copy.id })
  })

  it('looks a posting up in the database again after the run moved a row to its identity', async () => {
    const copy = row('board-copy', { source: 'board:freehire', externalId: 'fh-1', sourcePriority: getSourcePriority('board:freehire'), dedupeKey: 'other', applyUrl: link('x1') })
    const rows = [copy]
    database(rows)
    update.mockImplementation(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id)!, data))

    // The first upgrades the board copy to (ats:greenhouse, x1); the second, the same posting under another title and
    // link, must find that row rather than trust the prefetched "no row" and create a second one with the same identity.
    await upsertJobsForCompanyFromAts(company, [posting('x1'), posting('x1', { title: 'Principal Engineer', url: link('x1-alt') })])

    expect(findUnique).toHaveBeenCalledTimes(1)
    expect(upsert).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[1][0].where).toEqual({ id: copy.id })
  })
})
