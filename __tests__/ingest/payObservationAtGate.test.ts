const executeRaw = jest.fn(async (..._a: unknown[]) => 1)
jest.mock('../../lib/prisma', () => ({
  prisma: {
    job: { findFirst: async () => null, findMany: async () => [], findUnique: async () => null },
    $executeRaw: (...a: unknown[]) => executeRaw(...a),
  },
}))
jest.mock('../../lib/jobs/indexingQueue', () => ({ enqueueJobIndexingUpdate: jest.fn() }))

import type { Prisma } from '@prisma/client'
import { ingestJob } from '../../lib/ingest/index'
import { flushPayObservations } from '../../lib/salary/payObservations'
import type { ScrapedJobInput } from '../../lib/ingest/types'

// Step B of the salary pages (2026-12-05): a posting rejected for pay below the floor is still not stored as a job, but
// its pay is kept in PayObservation for the "all posted pay" figures.
const input = (over: Partial<ScrapedJobInput>): ScrapedJobInput =>
  ({
    externalId: '42',
    title: 'Senior SEO Manager',
    source: 'ats:ashby',
    rawCompanyName: 'Acme',
    resolvedCompany: { id: 'c1', name: 'Acme' },
    url: 'https://jobs.ashbyhq.com/acme/42',
    applyUrl: 'https://jobs.ashbyhq.com/acme/42',
    locationText: 'Madrid, Spain',
    salaryMin: 50_000,
    salaryMax: 60_000,
    salaryCurrency: 'EUR',
    salaryInterval: 'year',
    ...over,
  }) as ScrapedJobInput

describe('pay below the floor at ingest', () => {
  beforeEach(() => executeRaw.mockClear())

  it('is not stored as a job, but its pay is kept with its role, country and city', async () => {
    const result = await ingestJob(input({}))
    expect(result.status).toBe('skipped')
    expect(result.reason).toBe('salary-min-below-threshold:EUR')
    expect(executeRaw).not.toHaveBeenCalled() // queued: written in batches
    await flushPayObservations()
    expect(executeRaw).toHaveBeenCalledTimes(1)
    // The VALUES list: (id, source, externalId, companyId, title, roleSlug, countryCode, citySlug, currency, min, max, level)
    const [, ...values] = (executeRaw.mock.calls[0][1] as Prisma.Sql).values
    expect(values[0]).toBe('ats:ashby')
    expect(values[1]).toBe('42')
    expect(values[2]).toBe('c1')
    expect(String(values[4])).toContain('seo-manager')
    expect(values.slice(5)).toEqual(['ES', 'madrid', 'EUR', BigInt(50_000), BigInt(60_000), 'senior'])
  })

  it('keeps nothing for hourly pay or an intern', async () => {
    await ingestJob(input({ salaryInterval: 'hour', salaryMin: 30, salaryMax: 40 }))
    await ingestJob(input({ title: 'SEO Intern' }))
    await flushPayObservations()
    expect(executeRaw).not.toHaveBeenCalled()
  })
})
