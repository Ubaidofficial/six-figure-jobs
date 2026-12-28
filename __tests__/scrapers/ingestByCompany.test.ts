jest.mock('../../lib/prisma', () => ({ prisma: {} }))
jest.mock('../../lib/jobs/ingestBoardJob', () => ({ ingestBoardJob: jest.fn() }))

import { ingestBoardJob, type BoardJobInput } from '../../lib/jobs/ingestBoardJob'
import { INGEST_CONCURRENCY, ingestByCompany } from '../../lib/scrapers/ingestByCompany'
import { syncWorldwideBoards } from '../../lib/scrapers/worldwideBoards'

const ingest = ingestBoardJob as jest.MockedFunction<typeof ingestBoardJob>
const job = (externalId: string, rawCompanyName: string | null): BoardJobInput => ({ externalId, rawCompanyName, title: 'Engineer', url: `https://x.test/${externalId}` })
const tick = () => new Promise<void>((r) => setTimeout(r, 2))

beforeEach(() => ingest.mockReset())

it('saves several companies at once, up to the limit, and one company in order', async () => {
  let running = 0
  let most = 0
  const active = new Set<string>()
  const order: string[] = []
  ingest.mockImplementation(async (_board, input) => {
    const company = String(input.rawCompanyName).toLowerCase()
    expect(active.has(company)).toBe(false)
    active.add(company)
    most = Math.max(most, ++running)
    await tick()
    running--
    active.delete(company)
    order.push(input.externalId)
    return 'new'
  })
  const inputs = Array.from({ length: 10 }, (_, c) => [job(`${c}-1`, `Co${c}`), job(`${c}-2`, `CO${c}`)]).flat()
  const stats = { created: 0, updated: 0, skipped: 0 }
  await ingestByCompany('weworkremotely', inputs, stats)

  expect(most).toBe(INGEST_CONCURRENCY)
  expect(stats.created).toBe(20)
  for (let c = 0; c < 10; c++) expect(order.indexOf(`${c}-1`)).toBeLessThan(order.indexOf(`${c}-2`))
})

it('keeps jobs without a company name apart, and does nothing for an empty board', async () => {
  ingest.mockResolvedValue('skipped')
  const stats = { created: 0, updated: 0, skipped: 0 }
  await ingestByCompany('himalayas', [job('a', null), job('b', null)], stats)
  await ingestByCompany('himalayas', [], stats)
  expect(ingest).toHaveBeenCalledTimes(2)
  expect(stats.skipped).toBe(2)
})

it('the worldwide sync saves both boards, several companies at once', async () => {
  let running = 0
  let most = 0
  ingest.mockImplementation(async () => {
    most = Math.max(most, ++running)
    await tick()
    running--
    return 'new'
  })
  const rss = Array.from({ length: 6 }, (_, i) =>
    `<item><title>Co${i}: Engineer</title><region>Anywhere in the World</region><link>https://weworkremotely.com/remote-jobs/${i}</link></item>`).join('')
  const himalayas = { guid: 'h1', title: 'Engineer', companyName: 'Flex', applicationLink: 'https://himalayas.app/h1' }
  const original = global.fetch
  global.fetch = jest.fn(async (url: string) =>
    url.includes('himalayas') ? { ok: true, json: async () => ({ jobs: url.endsWith('page=1') ? [himalayas] : [] }) } : { ok: true, text: async () => rss },
  ) as unknown as typeof fetch
  try {
    const out = await syncWorldwideBoards()
    expect(out.weworkremotely).toEqual({ created: 6, updated: 0, skipped: 0 })
    expect(out.himalayas).toEqual({ created: 1, updated: 0, skipped: 0 })
    expect(most).toBe(INGEST_CONCURRENCY)
  } finally {
    global.fetch = original
  }
})
