import { buildPayObservation, describeAllPay, summarizeAllPay, type PayObservationArgs } from '../../lib/salary/payObservations'
import { buildLocationFaq } from '../../lib/salary/locationGuideContent'
import { summarizeLocationGuide } from '../../lib/salary/locationGuide'
import { buildCityHubFaq, summarizeCityHub } from '../../lib/salary/cityHub'

const base: PayObservationArgs = {
  rejection: 'salary-min-below-threshold:EUR',
  source: 'ats:greenhouse',
  externalId: 'gh-123',
  companyId: 'c1',
  title: 'SEO Manager',
  roleSlug: 'seo-manager',
  countryCode: 'es',
  citySlug: 'madrid',
  currency: 'eur',
  interval: 'year',
  minAnnual: BigInt(45_000),
  maxAnnual: BigInt(55_000),
  experienceLevel: null,
}

describe('buildPayObservation', () => {
  it('keeps the yearly pay of a posting rejected for pay below the floor', () => {
    expect(buildPayObservation(base)).toEqual({
      source: 'ats:greenhouse',
      externalId: 'gh-123',
      companyId: 'c1',
      title: 'SEO Manager',
      roleSlug: 'seo-manager',
      countryCode: 'ES',
      citySlug: 'madrid',
      currency: 'EUR',
      minAnnual: BigInt(45_000),
      maxAnnual: BigInt(55_000),
      experienceLevel: null,
    })
    expect(buildPayObservation({ ...base, rejection: 'salary-min-below-100k', currency: 'USD', minAnnual: 60_000, maxAnnual: null })?.maxAnnual).toBeNull()
  })

  it('keeps nothing rejected for another reason, or without yearly pay, a known currency or a country', () => {
    expect(buildPayObservation({ ...base, rejection: null })).toBeNull()
    expect(buildPayObservation({ ...base, rejection: 'missing-salary-min' })).toBeNull()
    expect(buildPayObservation({ ...base, interval: 'hour' })).toBeNull()
    expect(buildPayObservation({ ...base, interval: 'month' })).toBeNull()
    expect(buildPayObservation({ ...base, currency: 'INR' })).toBeNull() // no threshold
    expect(buildPayObservation({ ...base, currency: null })).toBeNull()
    expect(buildPayObservation({ ...base, countryCode: null })).toBeNull()
  })

  it('keeps nothing that does not read as a yearly salary below the floor', () => {
    expect(buildPayObservation({ ...base, minAnnual: 4_000, maxAnnual: 5_000 })).toBeNull() // a monthly figure
    expect(buildPayObservation({ ...base, minAnnual: 30_000, maxAnnual: 120_000 })).toBeNull() // top over 3x the bottom
    expect(buildPayObservation({ ...base, minAnnual: 50_000, maxAnnual: 40_000 })).toBeNull()
    expect(buildPayObservation({ ...base, minAnnual: 85_000, maxAnnual: 95_000 })).toBeNull() // at the floor: listed instead
  })
})

describe('summarizeAllPay', () => {
  const listed = [85_000, 90_000, 95_000, 100_000, 110_000, 120_000, 130_000]

  it('needs 10 postings, 3 of them below the floor', () => {
    expect(summarizeAllPay(listed, [50_000, 60_000])).toBeNull()
    expect(summarizeAllPay([90_000], [50_000, 60_000, 70_000])).toBeNull()
  })

  it('averages every posting once: listed and below the floor', () => {
    // 50k 60k 70k 85k 90k 95k 100k 110k 120k 130k
    expect(summarizeAllPay(listed, [50_000, 60_000, 70_000])).toEqual({
      count: 10,
      below: 3,
      mean: 91_000,
      median: 92_500,
      p25: 73_750,
      p75: 107_500,
    })
  })

  it('reads as one sentence with the counts', () => {
    const figures = summarizeAllPay(listed, [50_000, 60_000, 70_000])!
    expect(describeAllPay({ subject: 'SEO Manager postings', place: 'in Spain', bandLabel: '€80k+', figures, currency: 'EUR' })).toBe(
      'Across all 10 SEO Manager postings in Spain with stated yearly pay that we saw in the last 14 days (3 of them below €80k, which we do not list), the average is €91,000 a year and the median €93,000; the middle half pay €74,000 to €108,000.',
    )
  })
})

describe('"Is this the average" answers', () => {
  const at = new Date('2026-12-05T10:00:00Z')
  const rows = [90_000, 100_000, 110_000, 120_000, 130_000].map((v) => ({
    roleSlug: 'seo-manager',
    minAnnual: v,
    maxAnnual: v,
    experienceLevel: null,
    city: 'Madrid',
    citySlug: 'madrid',
    companyName: null,
    companySlug: null,
    updatedAt: at,
  }))
  const guide = summarizeLocationGuide(rows, 'EUR')
  const allPay = summarizeAllPay(guide.values, [40_000, 50_000, 60_000, 70_000, 80_000])

  it('stays "No" without the all-pay figures, and gives them when there are enough postings', () => {
    const q = (a: Array<{ q: string; a: string }>) => a.find((x) => x.q.startsWith('Is this the average'))!.a
    expect(q(buildLocationFaq({ roleName: 'SEO Manager', place: 'Spain', bandLabel: '€80k+', guide }))).toMatch(/^No\. /)
    const withAll = q(buildLocationFaq({ roleName: 'SEO Manager', place: 'Spain', bandLabel: '€80k+', guide, allPay }))
    expect(withAll).toContain('the average is €85,000 a year')
    expect(withAll).toContain('(5 of them below €80k,')
    const hub = summarizeCityHub(rows, 'EUR')
    expect(q(buildCityHubFaq({ city: 'Madrid', place: 'Madrid, Spain', bandLabel: '€80k+', hub }))).toMatch(/^No\. /)
    expect(q(buildCityHubFaq({ city: 'Madrid', place: 'Madrid, Spain', bandLabel: '€80k+', hub, allPay }))).toContain('Across all 10 job postings in Madrid')
  })
})
