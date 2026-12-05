import { buildCityHubAnswer, buildCityHubFaq, buildCityHubMetaDescription, summarizeCityHub, type CityHubRow } from '../../lib/salary/cityHub'

const at = new Date('2026-12-05T10:00:00Z')
const row = (roleSlug: string | null, min: number, max: number, over: Partial<CityHubRow> = {}): CityHubRow => ({
  roleSlug,
  minAnnual: BigInt(min),
  maxAnnual: BigInt(max),
  experienceLevel: 'senior',
  city: 'Madrid',
  citySlug: 'madrid',
  companyName: 'Acme',
  companySlug: 'acme',
  updatedAt: at,
  ...over,
})

const rows = [
  row('software-engineer', 80_000, 100_000),
  row('software-engineer', 90_000, 110_000),
  row('software-engineer', 100_000, 120_000),
  row('data-engineer', 110_000, 130_000, { companyName: 'Beta', companySlug: 'beta' }),
  row('data-engineer', 120_000, 140_000, { companyName: 'Beta', companySlug: 'beta' }),
  row('other', 80_000, 90_000),
  row('other', 85_000, 95_000),
  row('not-a-canonical-role-xyz', 85_000, 95_000),
  row('not-a-canonical-role-xyz', 85_000, 95_000),
]

describe('summarizeCityHub', () => {
  const hub = summarizeCityHub(rows, 'EUR')

  it('counts every listing in the city for the figures, all roles together', () => {
    expect(hub.guide.count).toBe(9)
    expect(hub.guide.currency).toBe('EUR')
    expect(hub.guide.figures?.median).toBe(90_000)
  })

  it('lists canonical roles with 2+ listings by name, never the catch-all "other" or an unknown slug', () => {
    expect(hub.roles.map((r) => [r.slug, r.name, r.count, r.median])).toEqual([
      ['software-engineer', 'Software Engineer', 3, 100_000],
      ['data-engineer', 'Data Engineer', 2, 125_000],
    ])
  })
})

describe('city hub text', () => {
  const hub = summarizeCityHub(rows, 'EUR')
  const args = { city: 'Madrid', place: 'Madrid, Spain', bandLabel: '€80k+', hub }

  it('answers first, in euros, naming the most listed roles', () => {
    expect(buildCityHubAnswer(args)).toBe(
      'Jobs in Madrid that pay €80k+ list a median of €90,000 a year; the middle half pay €90,000 to €110,000 (9 live listings). The most listed roles are Software Engineer and Data Engineer.',
    )
    expect(buildCityHubMetaDescription(args)).toMatch(/^Salaries in Madrid: €90,000 median from 9 live listings paying €80k\+\. By role \(Software Engineer, Data Engineer\)/)
  })

  it('never calls the figures the average, and never shows dollars on a euro page', () => {
    const faq = buildCityHubFaq(args)
    expect(faq.find((f) => f.q === 'Is this the average salary in Madrid?')?.a).toMatch(/^No\. We only list jobs that pay €80k\+ or more/)
    expect(faq.find((f) => f.q === 'Which roles pay the most in Madrid?')?.a).toMatch(/Data Engineer has the highest median at €125,000/)
    for (const f of faq) expect(`${f.q} ${f.a}`).not.toMatch(/\$/)
  })

  it('says why there are no figures below 5 listings', () => {
    const few = summarizeCityHub(rows.slice(0, 2), 'EUR')
    expect(buildCityHubAnswer({ ...args, hub: few })).toMatch(/2 live €80k\+ listings in Madrid, Spain right now, fewer than the 5 a median needs/)
  })
})
