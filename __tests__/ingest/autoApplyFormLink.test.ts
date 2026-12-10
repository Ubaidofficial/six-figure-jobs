const findFirst = jest.fn()
const update = jest.fn()
jest.mock('../../lib/prisma', () => ({
  prisma: { job: { findFirst: (...a: unknown[]) => findFirst(...a), findMany: async () => [], findUnique: async () => null, update: (...a: unknown[]) => update(...a) } },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))

import { cleanApplyUrlForSource, isAggregatorApplyUrl } from '../../lib/jobs/applyUrl'
import { ingestJob } from '../../lib/ingest/index'
import { getSourcePriority } from '../../lib/ingest/sourcePriority'
import type { ScrapedJobInput } from '../../lib/ingest/types'

// 4dayweek.io's job pages offer an auto-apply form on aiapply.co, one address for every job. The enrich step
// (scripts/enrich-apply-urls.ts) stored it as the apply link of 4dayweek jobs, so the self-heal took 34 different jobs for
// copies of one and expired them (Data Quality Guard, 2026-12-10 07:10 UTC; all with the same link, 33 companies).
const SOURCE = 'board:4dayweek'
const FORM = 'https://4dayweek.aiapply.co/product/auto-apply/form'
const PAGE = 'https://4dayweek.io/job/group-product-manager-at-digible-a9acbbfe'

describe("4dayweek's auto-apply form is not a job's apply link", () => {
  it('is a link we do not send applicants to, so the job page is used', () => {
    expect(isAggregatorApplyUrl(FORM)).toBe(true)
    expect(isAggregatorApplyUrl(FORM, SOURCE)).toBe(true)
    expect(cleanApplyUrlForSource(SOURCE, FORM, PAGE)).toBe(PAGE)
  })

  it('a refresh replaces a stored form link with the posting link the source sends', async () => {
    findFirst.mockResolvedValueOnce({
      id: 'board:4dayweek:1',
      title: 'Group Product Manager',
      company: 'Digible',
      companyId: 'c1',
      source: SOURCE,
      sourcePriority: getSourcePriority(SOURCE),
      dedupeKey: 'k',
      url: PAGE,
      applyUrl: FORM,
      countryCode: 'US',
      postedAt: new Date('2026-11-13T00:00:00Z'),
    })
    update.mockClear()
    const result = await ingestJob({
      externalId: '1',
      title: 'Group Product Manager',
      source: SOURCE,
      rawCompanyName: 'Digible',
      resolvedCompany: { id: 'c1', name: 'Digible' },
      url: PAGE,
      applyUrl: PAGE,
    } as ScrapedJobInput)
    expect(result.status).toBe('updated')
    expect(update.mock.calls[0][0].data.applyUrl).toBe(PAGE)
  })
})
