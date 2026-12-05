// Workday's careers page (the board's HTML) was read twice per board, once in scrapeWorkdayResult for the tenant name and
// again in scrapeWorkday, only to learn the tenant and site that the URL usually names already. It is the request Workday
// answered 429 most often: 149 of 278 retries in the 2026-12-05 scrape, and 47 of the 72 boards that got a 429 never got
// past it. The URL's tenant and site are now tried on the job API first; the page is read only when the API turns them
// down or finds no job under them.
import { scrapeWorkdayResult } from '../../lib/scrapers/ats/workday'

const realFetch = global.fetch
afterEach(() => {
  global.fetch = realFetch
})

type Board = { tenant: string; site: string; jobs: number }

/** A Workday host serving `boards` on the job API and a careers page naming `page` as its tenant and site. */
function workday(boards: Board[], page: { tenant: string; site: string }, opts: { listStatus?: number } = {}) {
  const calls: string[] = []
  global.fetch = jest.fn(async (input: any, init: any) => {
    const url = String(input)
    const api = url.match(/\/wday\/cxs\/([^/]+)\/([^/]+)(\/.*)$/)
    if (!api) {
      calls.push('page')
      return new Response(`<script>window.workday = { tenant: "${page.tenant}", siteId: "${page.site}" }</script>`, { status: 200 })
    }
    const [, tenant, site, rest] = api
    if (init?.method === 'POST') {
      calls.push(`list ${tenant}/${site}`)
      if (opts.listStatus) return new Response('', { status: opts.listStatus })
      const board = boards.find((b) => b.tenant === tenant && b.site === site)
      if (!board) return new Response('Not Found', { status: 404 })
      const offset = JSON.parse(init.body).offset
      const jobPostings = Array.from({ length: Math.max(0, Math.min(20, board.jobs - offset)) }, (_, i) => ({
        title: `Engineer ${offset + i}`,
        externalPath: `/job/x/Engineer_${offset + i}`,
      }))
      return new Response(JSON.stringify({ total: board.jobs, jobPostings }), { status: 200 })
    }
    calls.push(`detail ${tenant}/${site}`)
    const n = rest.split('_').pop()
    return new Response(JSON.stringify({ jobPostingInfo: { id: n, jobReqId: `R${n}`, title: `Engineer ${n}`, jobDescription: '<p>Build.</p>' } }), { status: 200 })
  }) as any
  return calls
}

const URL = 'https://heinz.wd1.myworkdayjobs.com/KraftHeinz_Careers'

describe('Workday careers page', () => {
  it('is not read when the URL names a tenant and site the job API knows', async () => {
    const calls = workday([{ tenant: 'heinz', site: 'KraftHeinz_Careers', jobs: 2 }], { tenant: 'heinz', site: 'KraftHeinz_Careers' })

    const result = await scrapeWorkdayResult(URL)

    expect(result.success).toBe(true)
    expect(result.success && result.jobs.map((j) => j.externalId)).toEqual(['heinz:R0', 'heinz:R1'])
    expect(result.success && result.company).toBe('heinz/KraftHeinz_Careers')
    expect(calls.filter((c) => c === 'page')).toHaveLength(0)
  })

  it("is read once, and its tenant and site used, when the job API turns the URL's down", async () => {
    const calls = workday([{ tenant: 'kraftheinz', site: 'External', jobs: 1 }], { tenant: 'kraftheinz', site: 'External' })

    const result = await scrapeWorkdayResult(URL)

    expect(result.success && result.jobs.map((j) => j.externalId)).toEqual(['kraftheinz:R0'])
    expect(calls.filter((c) => c === 'page')).toHaveLength(1)
    expect(calls).toContain('list heinz/KraftHeinz_Careers')
    expect(calls).toContain('list kraftheinz/External')
  })

  it('is read when the guessed site has no job, and its site used when it differs', async () => {
    const calls = workday(
      [
        { tenant: 'mmm', site: 'search', jobs: 0 },
        { tenant: 'mmm', site: 'MMM_Careers', jobs: 1 },
      ],
      { tenant: 'mmm', site: 'MMM_Careers' },
    )

    const result = await scrapeWorkdayResult('https://mmm.wd1.myworkdayjobs.com/search')

    expect(result.success && result.jobs).toHaveLength(1)
    expect(result.success && result.company).toBe('mmm/MMM_Careers')
    expect(calls.filter((c) => c === 'page')).toHaveLength(1)
  })

  it('leaves an empty board empty when the page names the same tenant and site', async () => {
    const calls = workday([{ tenant: 'heinz', site: 'KraftHeinz_Careers', jobs: 0 }], { tenant: 'heinz', site: 'KraftHeinz_Careers' })

    const result = await scrapeWorkdayResult(URL)

    expect(result.success && result.jobs).toEqual([])
    expect(calls.filter((c) => c.startsWith('list'))).toHaveLength(1)
  })

  it('does not fall back to the page when the job API rate-limits (429)', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const calls = workday([], { tenant: 'heinz', site: 'KraftHeinz_Careers' }, { listStatus: 429 })

    const result = await scrapeWorkdayResult(URL)

    expect(result.success).toBe(false)
    expect(!result.success && result.error).toMatch(/429/)
    expect(calls.filter((c) => c === 'page')).toHaveLength(0)
  })

  it('reads the page when the host has a hyphen, which may stand for an underscore in the tenant', async () => {
    // Magnite: osv-rubicon.wd5.myworkdayjobs.com serves the tenant osv_rubicon; its stored jobs are "osv_rubicon:<req>".
    const calls = workday(
      [
        { tenant: 'osv_rubicon', site: 'MagniteCareers', jobs: 1 },
        { tenant: 'osv-rubicon', site: 'MagniteCareers', jobs: 1 },
      ],
      { tenant: 'osv_rubicon', site: 'MagniteCareers' },
    )

    const result = await scrapeWorkdayResult('https://osv-rubicon.wd5.myworkdayjobs.com/MagniteCareers')

    expect(result.success && result.jobs.map((j) => j.externalId)).toEqual(['osv_rubicon:R0'])
    expect(calls.filter((c) => c === 'page')).toHaveLength(1)
    expect(calls).not.toContain('list osv-rubicon/MagniteCareers')
  })

  it('still reads the page for a URL that names no site', async () => {
    const calls = workday([{ tenant: 'acme', site: 'External', jobs: 1 }], { tenant: 'acme', site: 'External' })

    const result = await scrapeWorkdayResult('https://acme.wd5.myworkdayjobs.com/')

    expect(result.success && result.jobs).toHaveLength(1)
    expect(calls.filter((c) => c === 'page')).toHaveLength(1)
  })
})
