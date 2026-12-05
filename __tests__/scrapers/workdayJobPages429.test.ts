// Workday job pages refused with HTTP 429 after their 3 tries (0.5 and 1 s apart) were skipped, so their jobs were neither
// refreshed nor added: 155 job pages on 43 boards in the 2026-12-05 scrape (run 47570617697), up to 28 on one board, while
// 746 of the 901 pages that got a 429 went through on a quick retry. They are now asked again after a pause, one at a time,
// once the board's other pages are read.
import { scrapeWorkdayResult } from '../../lib/scrapers/ats/workday'

const realFetch = global.fetch
let warn: jest.SpyInstance
beforeEach(() => {
  jest.useFakeTimers()
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  jest.useRealTimers()
  global.fetch = realFetch
  jest.restoreAllMocks()
})

const URL = 'https://heinz.wd1.myworkdayjobs.com/KraftHeinz_Careers'

/** A board of `jobs` jobs whose job page n answers `status(n, call)` on its call-th request; `listDelayMs` slows the list. */
function board(jobs: number, status: (n: number, call: number) => number, listDelayMs = 0) {
  const calls = new Map<number, number>()
  global.fetch = jest.fn(async (input: any, init: any) => {
    const url = String(input)
    if (init?.method === 'POST') {
      if (listDelayMs) await new Promise((resolve) => setTimeout(resolve, listDelayMs))
      const offset = JSON.parse(init.body).offset
      const jobPostings = Array.from({ length: Math.max(0, Math.min(20, jobs - offset)) }, (_, i) => ({
        title: `Engineer ${offset + i}`,
        externalPath: `/job/x/Engineer_${offset + i}`,
      }))
      return new Response(JSON.stringify({ total: jobs, jobPostings }), { status: 200 })
    }
    const n = Number(url.split('_').pop())
    const call = (calls.get(n) ?? 0) + 1
    calls.set(n, call)
    const code = status(n, call)
    if (code !== 200) return new Response('', { status: code })
    return new Response(JSON.stringify({ jobPostingInfo: { id: n, jobReqId: `R${n}`, title: `Engineer ${n}`, jobDescription: '<p>Build.</p>' } }), {
      status: 200,
    })
  }) as any
  return calls
}

/** Runs the scrape with the clock moved on in steps, so its backoff and pause waits take no real time. */
async function scrape(url: string) {
  let done = false
  const result = scrapeWorkdayResult(url).finally(() => {
    done = true
  })
  while (!done) await jest.advanceTimersByTimeAsync(250)
  return result
}

const ids = (result: Awaited<ReturnType<typeof scrapeWorkdayResult>>) => (result.success ? result.jobs.map((j) => j.externalId) : null)

describe('Workday job pages refused with 429', () => {
  it('are asked again after a pause and kept when Workday answers', async () => {
    const calls = board(5, (n, call) => (n === 2 && call <= 3 ? 429 : 200))

    const result = await scrape(URL)

    expect(ids(result)).toEqual(['heinz:R0', 'heinz:R1', 'heinz:R2', 'heinz:R3', 'heinz:R4'])
    expect(calls.get(2)).toBe(4)
  })

  it('stop being asked at the first one still refused, and the board keeps its other jobs', async () => {
    const calls = board(6, (n) => (n === 2 || n === 4 ? 429 : 200))

    const result = await scrape(URL)

    expect(ids(result)).toEqual(['heinz:R0', 'heinz:R1', 'heinz:R3', 'heinz:R5'])
    expect(calls.get(2)).toBe(6) // 3 tries, then 3 more after the pause
    expect(calls.get(4)).toBe(3) // not asked again: Workday was still refusing
  })

  it('are not asked again when another error skipped the page', async () => {
    const calls = board(3, (n) => (n === 1 ? 404 : 200))

    const result = await scrape(URL)

    expect(ids(result)).toEqual(['heinz:R0', 'heinz:R2'])
    expect(calls.get(1)).toBe(1)
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/after a pause/)
  })

  it('are not asked again once the board has run for a minute, so the scrape does not time the whole board out', async () => {
    const calls = board(3, (n) => (n === 1 ? 429 : 200), 61_000)

    const result = await scrape(URL)

    expect(ids(result)).toEqual(['heinz:R0', 'heinz:R2'])
    expect(calls.get(1)).toBe(3)
  })
})
