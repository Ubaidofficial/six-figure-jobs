import axios from 'axios'
import { collectFreehireJobs, resetDataLinksRefused, type FreehireJob } from '../../lib/scrapers/freehire'
import { isJobBoardApplyUrl } from '../../lib/jobs/applyUrl'

jest.mock('axios')
const get = axios.get as jest.Mock

// Since 2026-11-25 freehire's public reads leave `url` empty when `apply_url` (a freehire redirect) is set; the employer's
// own link comes only from the API plan's /data/jobs/{slug}.
const rec = (i: number, extra: Partial<FreehireJob> = {}): FreehireJob => ({
  public_slug: `slug-${i}`,
  external_id: `ext-${i}`,
  url: '',
  title: `Job ${i}`,
  posted_at: new Date(Date.now() - 3_600_000).toISOString(),
  closed_at: null,
  reality: { class: 'fresh', fake_freshness: false },
  enrichment: { salary_min: 200000, salary_currency: 'USD', salary_period: 'year' },
  ...extra,
})
const search = (jobs: FreehireJob[]) => ({ data: { data: jobs, meta: { total: jobs.length, limit: 100, offset: 0 } } })
const since = new Date(Date.now() - 48 * 3_600_000)

async function withImmediateTimers<T>(fn: () => Promise<T>): Promise<T> {
  const spy = jest.spyOn(global, 'setTimeout').mockImplementation(((cb: () => void) => {
    cb()
    return 0
  }) as unknown as typeof setTimeout)
  try {
    return await fn()
  } finally {
    spy.mockRestore()
  }
}

describe('freehire employer links from /data/jobs', () => {
  beforeEach(() => {
    get.mockReset()
    resetDataLinksRefused()
  })

  it('reads the link for each job it would publish, once, and lists the job under the employer link', async () => {
    const jobs = [rec(1), rec(2, { closed_at: '2026-11-20T00:00:00Z' }), rec(3, { url: 'https://boards.greenhouse.io/acme/jobs/3?utm_source=freehire.me' })]
    get.mockImplementation(async (url: string) => {
      if (url.includes('/data/jobs/')) return { data: { data: { url: 'https://jobs.ashbyhq.com/acme/1?utm_source=freehire.me' } } }
      return search(jobs)
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    const dataCalls = get.mock.calls.map((c) => c[0] as string).filter((u) => u.includes('/data/jobs/'))
    // Only job 1: job 2 is closed (not published) and job 3 still carries its link. Read once although every market returns it.
    expect(dataCalls).toEqual(['https://freehire.me/api/v1/data/jobs/slug-1'])
    const byId = new Map(r.inputs.map((i) => [i.externalId, i]))
    expect(byId.get('ext-1')?.applyUrl).toBe('https://jobs.ashbyhq.com/acme/1')
    expect(byId.get('ext-3')?.applyUrl).toBe('https://boards.greenhouse.io/acme/jobs/3')
    expect(byId.has('ext-2')).toBe(false)
  })

  it('never lists a job under the freehire redirect when /data/jobs has no link for it', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.includes('/data/jobs/')) throw Object.assign(new Error('404'), { response: { status: 404 } })
      return search([rec(1, { apply_url: 'https://freehire.me/api/v1/go/slug-1?src=web' } as Partial<FreehireJob>)])
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    expect(r.inputs).toEqual([])
    expect(r.errors).toEqual([])
  })

  it.each([502, 503, 504])('retries a short freehire outage (%i) on one job instead of failing its market (the 2027-01-01 15:19 sync)', async (status) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    let calls = 0
    get.mockImplementation(async (url: string) => {
      if (!url.includes('/data/jobs/')) return search([rec(1)])
      calls++
      if (calls <= 2) throw Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, headers: {} } })
      return { data: { data: { url: 'https://jobs.ashbyhq.com/acme/1' } } }
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    expect(r.errors).toEqual([])
    expect(r.inputs.map((i) => i.applyUrl)).toEqual(['https://jobs.ashbyhq.com/acme/1'])
    expect(calls).toBe(3)
    warn.mockRestore()
  })

  it('stops after three retries and reports the market when freehire stays down', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    let searches = 0
    let reads = 0
    get.mockImplementation(async (url: string) => {
      if (!url.includes('/data/jobs/')) return search(searches++ === 0 ? [rec(1)] : [])
      reads++
      throw Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, headers: {} } })
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toMatch(/503/)
    expect(reads).toBe(4)
    warn.mockRestore()
    err.mockRestore()
  })

  it('lists jobs under freehire\'s redirect when the key has no API plan (/data/jobs answers 403), asking /data/jobs once', async () => {
    const redirect = (i: number) => `https://freehire.me/api/v1/go/slug-${i}?src=web`
    get.mockImplementation(async (url: string) => {
      if (url.includes('/data/jobs/')) throw Object.assign(new Error('403'), { response: { status: 403 } })
      return search([1, 2, 3].map((i) => rec(i, { apply_url: redirect(i) })))
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    expect(r.errors).toEqual([])
    const byId = new Map(r.inputs.map((i) => [i.externalId, i]))
    expect(byId.get('ext-1')?.applyUrl).toBe(redirect(1))
    expect(byId.get('ext-3')?.applyUrl).toBe(redirect(3))
    // The first refusal settles it: the other jobs are not asked (LINK_CONCURRENCY workers may each have asked once).
    expect(get.mock.calls.filter((c) => String(c[0]).includes('/data/jobs/')).length).toBeLessThanOrEqual(4)
  })

  it('takes no link but freehire\'s own redirect from apply_url', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.includes('/data/jobs/')) throw Object.assign(new Error('401'), { response: { status: 401 } })
      return search([rec(1, { apply_url: 'https://elsewhere.example/jobs/1' })])
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    expect(r.inputs).toEqual([])
  })

  it('treats freehire\'s redirect as a job-board link, so it never replaces an employer link a job already has', () => {
    expect(isJobBoardApplyUrl('https://freehire.me/api/v1/go/slug-1?src=web')).toBe(true)
    expect(isJobBoardApplyUrl('https://jobs.ashbyhq.com/acme/1')).toBe(false)
  })
})

describe('job-board links on freehire jobs', () => {
  beforeEach(() => get.mockReset())

  it('lists the job under the employer link when another source has the same posting, and keeps the board link when none does', async () => {
    const jobs = [rec(1), rec(2)]
    get.mockImplementation(async (url: string) => {
      if (url.endsWith('/data/jobs/slug-1')) return { data: { data: { url: 'https://www.linkedin.com/jobs/view/1' } } }
      if (url.endsWith('/data/jobs/slug-2')) return { data: { data: { url: 'https://www.whatjobs.com/job/2' } } }
      if (url.endsWith('/jobs/slug-1/copies')) return { data: { data: [{ public_slug: 'copy-1' }] } }
      if (url.endsWith('/data/jobs/copy-1')) return { data: { data: { url: 'https://acme.wd5.myworkdayjobs.com/External/job/R1' } } }
      if (url.includes('/copies')) return { data: { data: [] } }
      return search(jobs)
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    const byId = new Map(r.inputs.map((i) => [i.externalId, i]))
    expect(byId.get('ext-1')?.applyUrl).toBe('https://acme.wd5.myworkdayjobs.com/External/job/R1')
    expect(byId.get('ext-2')?.applyUrl).toBe('https://www.whatjobs.com/job/2')
    expect(r.markets[0].directLinks).toBe(1)
  })
})

describe('aggregator links on freehire jobs', () => {
  beforeEach(() => get.mockReset())

  // 1,744 live freehire jobs had only a dice.com link on 2026-12-04; the ingest drops such a link, so the page had no
  // apply button. The employer's own link is looked up for them as for job-board links.
  it('looks up the employer link behind a Dice link', async () => {
    const jobs = [rec(1, { url: 'https://www.dice.com/job-detail/abc' })]
    get.mockImplementation(async (url: string) => {
      if (url.endsWith('/jobs/slug-1/copies')) return { data: { data: [{ public_slug: 'copy-1' }] } }
      if (url.endsWith('/data/jobs/copy-1')) return { data: { data: { url: 'https://jobs.lever.co/acme/1' } } }
      if (url.includes('/data/jobs/')) return { data: { data: {} } }
      if (url.includes('/copies')) return { data: { data: [] } }
      return search(jobs)
    })
    const r = await withImmediateTimers(() => collectFreehireJobs({ since, withDescriptionPay: false }))
    expect(r.inputs[0]?.applyUrl).toBe('https://jobs.lever.co/acme/1')
  })
})
