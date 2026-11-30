import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('@/lib/jobs/publicStats', () => ({ loadPublicSiteStats: jest.fn() }))
jest.mock('@/lib/jobs/siteCounts', () => ({ loadSiteCounts: jest.fn() }))
jest.mock('@/lib/sponsors/slots', () => ({ ...jest.requireActual('@/lib/sponsors/slots'), loadSponsorSlots: jest.fn() }))
jest.mock('../../app/post-a-job/page.module.css', () => new Proxy({}, { get: (_t, key) => String(key) }))
jest.mock('@/components/sponsors/SponsorStrip.module.css', () => new Proxy({}, { get: (_t, key) => String(key) }))
jest.mock('../../app/post-a-job/AdvertiseForm', () => ({ AdvertiseForm: () => createElement('form', { 'data-testid': 'advertise-form' }) }))

import PostAJobPage, { metadata } from '../../app/post-a-job/page'
import { loadPublicSiteStats } from '@/lib/jobs/publicStats'
import { loadSiteCounts } from '@/lib/jobs/siteCounts'
import { loadSponsorSlots } from '@/lib/sponsors/slots'

const render = async () => renderToStaticMarkup(await PostAJobPage())

describe('advertise page', () => {
  beforeEach(() => {
    ;(loadPublicSiteStats as jest.Mock).mockResolvedValue({ totalJobs: 13272, totalCompaniesHiring: 3178 })
    ;(loadSiteCounts as jest.Mock).mockResolvedValue({ byCountry: new Array(24).fill({ code: 'US', count: 1 }) })
    ;(loadSponsorSlots as jest.Mock).mockResolvedValue([])
  })

  it('is indexable (first sitemap wave) and keeps its canonical', () => {
    expect(metadata.robots).toEqual({ index: true, follow: true })
    expect(String((metadata.alternates as { canonical: string }).canonical)).toMatch(/\/post-a-job$/)
  })

  it('shows the live numbers it is given', async () => {
    const html = await render()
    expect(html).toContain('13,272')
    expect(html).toContain('3,178')
    expect(html).toContain('>24<')
  })

  it('keeps the job and company numbers when only the country count fails', async () => {
    ;(loadSiteCounts as jest.Mock).mockRejectedValue(new Error('timeout'))
    const html = await render()
    expect(html).toContain('13,272')
    expect(html).not.toContain('>countries<')
  })

  it('leaves the numbers out, and still renders the form, when the database cannot be read', async () => {
    ;(loadPublicSiteStats as jest.Mock).mockRejectedValue(new Error('db down'))
    const html = await render()
    expect(html).not.toContain('The site today')
    expect(html).toContain('data-testid="advertise-form"')
  })

  it('books through the on-page form, not a mailto: link', async () => {
    const html = await render()
    expect(html).toContain('href="#book"')
    expect(html).toContain('id="book"')
    expect(html).not.toContain('mailto:support@6figjobs.com?')
  })

  // Owner's decision, 2026-11-30: a launch price of $1 a day, 7 days at least.
  it('states the launch price in the hero, the spec list and the meta description', async () => {
    const html = (await render()).replace(/<!-- -->/g, '')
    expect(html).toContain('the dates you choose, $1 a day.')
    expect(html).toContain('$1 per day, 7-day minimum ($7 a week, $30 for 30 days)')
    expect(String(metadata.description)).toContain('$1 a day')
  })

  it('keeps the #how-it-works anchor that old links point to', async () => {
    expect(await render()).toContain('id="how-it-works"')
  })

  it('shows how many slots are open, and the next open day when both are taken', async () => {
    expect(await render()).toContain('2 of 2 slots open')
    ;(loadSponsorSlots as jest.Mock).mockResolvedValue([{ until: '2026-12-20' }, { until: '2026-12-12' }])
    expect(await render()).toContain('Both slots booked · next opens Dec 13')
  })

  it('tells employers their jobs are listed free, with no posting', async () => {
    const html = await render()
    expect(html).toContain('id="hiring"')
    expect(html).toContain('listed free')
  })

  it('states the real rules: always labelled, no effect on job order', async () => {
    const html = await render()
    expect(html).toContain('Sponsored')
    expect(html).toContain('never changes the order of jobs')
  })

  it('does not claim visitor or traffic numbers it cannot back', async () => {
    const html = await render()
    expect(html).not.toMatch(/monthly (active )?(users|visitors)|page views|impressions/i)
  })
})
