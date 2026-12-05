import { summarizeLocationGuide, type LocationRow } from '../../lib/salary/locationGuide'
import { buildLocationAnswer, buildLocationFaq, buildLocationMetaDescription, withArticle } from '../../lib/salary/locationGuideContent'

const at = new Date('2026-12-04T10:00:00Z')
const row = (min: number, max: number | null, over: Partial<LocationRow> = {}): LocationRow => ({
  minAnnual: BigInt(min),
  maxAnnual: max == null ? null : BigInt(max),
  experienceLevel: 'senior',
  city: 'Madrid',
  citySlug: 'madrid',
  companyName: 'Acme',
  companySlug: 'acme',
  updatedAt: at,
  ...over,
})

describe('summarizeLocationGuide', () => {
  // The old page pooled both ends of every range and took the middle one, with any number of listings, and printed it
  // with "$" on a € page ("$107,837" on /salary/software-engineer/spain/madrid from 1 listing).
  it('counts each listing once at its midpoint, in the page currency', () => {
    const g = summarizeLocationGuide([row(80_000, 100_000), row(90_000, 110_000), row(100_000, 120_000), row(110_000, 130_000), row(120_000, 140_000)], 'EUR')
    expect(g.currency).toBe('EUR')
    expect(g.count).toBe(5)
    expect(g.figures).toMatchObject({ median: 110_000, p25: 100_000, p75: 120_000, lowest: 80_000, highest: 140_000 })
  })

  it('shows no figures below 5 listings', () => {
    const g = summarizeLocationGuide([row(80_000, 100_000)], 'EUR')
    expect(g.count).toBe(1)
    expect(g.figures).toBeNull()
    expect(g.levels).toBeNull()
  })

  it('lists cities and companies with at least 2 listings, never an ATS id as a name', () => {
    const rows = [
      row(90_000, 110_000),
      row(100_000, 120_000),
      row(80_000, 90_000, { city: 'Barcelona', citySlug: 'barcelona', companyName: 'Beta', companySlug: 'beta' }),
      row(85_000, 95_000, { city: 'Barcelona', citySlug: 'barcelona', companyName: 'Beta', companySlug: 'beta' }),
      row(85_000, 95_000, { city: 'Valencia', citySlug: 'valencia', companyName: '9c26369c-d400-4eb7-a9b3-ab8f6469f9e8', companySlug: '9c26369c-d400-4eb7-a9b3-ab8f6469f9e8' }),
    ]
    const g = summarizeLocationGuide(rows, 'EUR')
    expect(g.cities.map((c) => [c.name, c.count, c.median])).toEqual([
      ['Madrid', 2, 105_000],
      ['Barcelona', 2, 87_500],
    ])
    expect(g.companies.map((c) => c.name)).toEqual(['Acme', 'Beta'])
  })
})

describe('location guide text', () => {
  const guide = summarizeLocationGuide(
    [row(80_000, 100_000), row(90_000, 110_000), row(100_000, 120_000), row(110_000, 130_000), row(120_000, 140_000)],
    'EUR',
  )
  const args = { roleName: 'SEO Manager', place: 'Spain', bandLabel: '€80k+', guide }

  it('answers first, in euros, with the sample size', () => {
    expect(buildLocationAnswer(args)).toBe(
      'SEO Manager jobs in Spain that pay €80k+ list a median of €110,000 a year; the middle half pay €100,000 to €120,000 (5 live listings).',
    )
    expect(buildLocationMetaDescription(args)).toMatch(/^SEO Manager salary in Spain: €110,000 median/)
  })

  it('never calls the figures the average', () => {
    const faq = buildLocationFaq(args)
    const average = faq.find((f) => f.q.includes('average'))
    expect(average?.a).toMatch(/^No\. We only list jobs that pay €80k\+ or more/)
    for (const f of faq) expect(`${f.q} ${f.a}`).not.toMatch(/\$/)
  })

  it('says why there are no figures when there are too few listings', () => {
    const few = summarizeLocationGuide([row(80_000, 100_000)], 'EUR')
    expect(buildLocationAnswer({ ...args, guide: few })).toMatch(/1 live €80k\+ SEO Manager listing in Spain right now, fewer than the 5 a median needs/)
    const none = summarizeLocationGuide([], 'EUR')
    expect(buildLocationAnswer({ ...args, guide: none })).toMatch(/no live €80k\+ SEO Manager listings in Spain/)
  })

  it('uses the right article', () => {
    expect(withArticle('SEO Manager')).toBe('an SEO Manager')
    expect(withArticle('Engineering Manager')).toBe('an Engineering Manager')
    expect(withArticle('UX Designer')).toBe('a UX Designer')
    expect(withArticle('Software Engineer')).toBe('a Software Engineer')
    expect(withArticle('Security Engineer')).toBe('a Security Engineer')
  })
})
