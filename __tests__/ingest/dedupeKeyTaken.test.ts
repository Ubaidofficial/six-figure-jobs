// The database allows one row per (companyId, dedupeKey). A re-posted job is matched to the live copy that has its apply
// link, not to the old posting's row, which still holds the title-and-place key: writing that key onto the copy failed
// with "Unique constraint failed on the fields: (`companyId`,`dedupeKey`)", so the copy was never handed to the employer
// (10-12 of the same jobs in every freehire full sync, about 100 in the 2026-12-28 daily scrape). This fake database
// enforces the constraint.
type Row = Record<string, unknown>
let rows: Row[] = []
const update = jest.fn()
const upsert = jest.fn()
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) => (v && typeof v === 'object' && 'not' in v ? row[k] !== (v as { not: unknown }).not : row[k] === v))
jest.mock('../../lib/prisma', () => ({
  prisma: {
    job: {
      findFirst: async ({ where }: { where: Row }) => rows.find((r) => matches(r, where)) ?? null,
      findMany: async () => [],
      findUnique: async ({ where }: { where: Row }) =>
        rows.find((r) => matches(r, (where.externalId_source as Row) ?? where)) ?? null,
      update: async (args: { where: Row; data: Row }) => {
        const row = rows.find((r) => r.id === args.where.id)!
        // Prisma leaves a field alone when its value is undefined.
        const next = { ...row, ...Object.fromEntries(Object.entries(args.data).filter(([, v]) => v !== undefined)) } as Row
        if (rows.some((r) => r !== row && r.companyId === next.companyId && r.dedupeKey === next.dedupeKey)) {
          throw new Error('Unique constraint failed on the fields: (`companyId`,`dedupeKey`)')
        }
        Object.assign(row, next)
        update(args)
        return row
      },
      upsert: (...a: unknown[]) => upsert(...a),
    },
  },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))
jest.mock('../../lib/jobs/indexingNotifications', () => ({ notifyJobInsertedForIndexing: jest.fn() }))

import { makeJobDedupeKey } from '../../lib/ingest/dedupeHelpers'
import { ingestJob } from '../../lib/ingest/index'
import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import type { ScrapedJobInput } from '../../lib/ingest/types'

const ATS = 'ats:greenhouse'
const FREEHIRE = 'board:freehire'
const TITLE = 'Insider Risk Investigator'
const PLACE = 'New York, NY'
const KEY = makeJobDedupeKey('c1', TITLE, PLACE)
const link = (id: string) => `https://job-boards.greenhouse.io/acme/jobs/${id}`

const posting = (over: Partial<ScrapedJobInput> = {}) =>
  ({
    externalId: '200',
    title: TITLE,
    source: ATS,
    rawCompanyName: 'Acme',
    url: link('200'),
    applyUrl: link('200'),
    locationText: PLACE,
    salaryMin: 150000,
    salaryMax: 190000,
    salaryCurrency: 'USD',
    resolvedCompany: { id: 'c1', name: 'Acme' },
    ...over,
  }) as ScrapedJobInput
const oldPosting = (over: Row = {}): Row => ({
  id: 'ats:greenhouse:100', externalId: '100', source: ATS, sourcePriority: getSourcePriority(ATS), title: TITLE,
  company: 'Acme', companyId: 'c1', dedupeKey: KEY, url: link('100'), applyUrl: link('100'), isExpired: true, ...over,
})
const boardCopy = (over: Row = {}): Row => ({
  id: 'board:freehire:7', externalId: '7', source: FREEHIRE, sourcePriority: getSourcePriority(FREEHIRE), title: `${TITLE} (NYC)`,
  company: 'Acme', companyId: 'c1', dedupeKey: 'c1::insider risk investigator nyc::', url: link('200'), applyUrl: link('200'), isExpired: false, ...over,
})

beforeEach(() => {
  update.mockClear()
  upsert.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})

describe('the title-and-place key is held by another row', () => {
  it.each([
    ['an expired old posting', { isExpired: true }],
    ['a live old posting', { isExpired: false }],
  ])("%s: the employer's posting takes over the copy, which keeps its own key", async (_name, old) => {
    rows = [oldPosting(old), boardCopy()]
    const result = await ingestJob(posting())
    expect(result).toMatchObject({ status: 'upgraded', jobId: 'board:freehire:7' })
    expect(rows[1]).toMatchObject({ source: ATS, externalId: '200', title: TITLE, dedupeKey: 'c1::insider risk investigator nyc::' })
    expect(rows[0]).toEqual(oldPosting(old))

    // The next sync finds the posting's own row and refreshes it.
    expect(await ingestJob(posting())).toMatchObject({ status: 'updated', jobId: 'board:freehire:7' })
    expect(rows).toHaveLength(2)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('a copy filed under another company moves to the employer and keeps its key', async () => {
    rows = [oldPosting(), boardCopy({ companyId: 'legal-tech', company: 'Legal Tech', dedupeKey: 'legal-tech::x::' })]
    expect(await ingestJob(posting())).toMatchObject({ status: 'upgraded', jobId: 'board:freehire:7' })
    expect(rows[1]).toMatchObject({ companyId: 'c1', company: 'Acme', dedupeKey: 'legal-tech::x::' })
  })

  it('a job moved off an identifier company name on refresh keeps its key', async () => {
    const id = '9c26369c-d400-4b0e-9a53-0d4a1b1f6a11'
    rows = [oldPosting(), oldPosting({ id: 'ats:greenhouse:200', externalId: '200', companyId: 'c0', company: id, dedupeKey: 'c0::x::', url: link('200'), applyUrl: link('200'), isExpired: false })]
    expect(await ingestJob(posting())).toMatchObject({ status: 'updated', jobId: 'ats:greenhouse:200' })
    expect(rows[1]).toMatchObject({ companyId: 'c1', company: 'Acme', dedupeKey: 'c0::x::' })
  })
})

it('a free key is still written on the upgraded copy', async () => {
  rows = [boardCopy()]
  expect((await ingestJob(posting())).status).toBe('upgraded')
  expect(rows[0].dedupeKey).toBe(KEY)
})
