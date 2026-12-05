import {
  SALARY_LOCATION_BATCHES,
  SALARY_LOCATION_BATCH_COUNT,
  getReleasedSalaryLocationBatch,
  getReleasedSalaryLocationBatchNumbers,
  getSalaryLocationBatch,
  isSalaryLocationReleased,
} from '../../lib/seo/salaryLocationBatches'
import { countryCodeToSlug, salaryCountrySlug, salaryCountrySlugToCode } from '../../lib/seo/countrySlug'

describe('salary location batches', () => {
  afterEach(() => {
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
    delete process.env.SALARY_LOCATION_BATCH_SCHEDULE
  })

  it('releases Spain first and nothing else by default', () => {
    expect(getReleasedSalaryLocationBatch()).toBe(1)
    expect(getReleasedSalaryLocationBatchNumbers()).toEqual([1])
    expect(isSalaryLocationReleased('ES', null)).toBe(true)
    expect(isSalaryLocationReleased('ES', 'barcelona')).toBe(true)
    expect(isSalaryLocationReleased('GB', null)).toBe(false)
    expect(isSalaryLocationReleased('US', 'new-york')).toBe(false)
  })

  it('puts every country in one batch for its country pages and one later batch for its cities, each with a slug', () => {
    const seen = new Set<string>()
    for (const key of SALARY_LOCATION_BATCHES.flat()) {
      expect(seen.has(key)).toBe(false)
      seen.add(key)
      const [code, part] = key.split(':')
      if (code === '*') continue
      expect(countryCodeToSlug(code)).toBeTruthy() // a named country keeps the site's own URL slug
      if (part === 'cities') expect(getSalaryLocationBatch(code, true)!).toBeGreaterThanOrEqual(getSalaryLocationBatch(code, false)!)
    }
    // Every other country: batch 7 for its country pages, 8 for its cities, under its English name.
    expect(getSalaryLocationBatch('IN', false)).toBe(7)
    expect(getSalaryLocationBatch('in', true)).toBe(8)
    expect(salaryCountrySlug('IN')).toBe('india')
    expect(salaryCountrySlug('CZ')).toBe('czech-republic')
    expect(salaryCountrySlugToCode('india')).toBe('IN')
    expect(salaryCountrySlug('ES')).toBe('spain') // the site's slug wins
    expect(getSalaryLocationBatch('XX', false)).toBeNull() // not a country
    expect(getSalaryLocationBatch('', false)).toBeNull()
  })

  it('follows the manual batch or the schedule, whichever is further, within the batch count', () => {
    process.env.SALARY_LOCATION_RELEASED_BATCH = '3'
    expect(getReleasedSalaryLocationBatch()).toBe(3)
    expect(isSalaryLocationReleased('DE', null)).toBe(true)
    expect(isSalaryLocationReleased('DE', 'berlin')).toBe(false) // city pages: batch 5
    process.env.SALARY_LOCATION_RELEASED_BATCH = '99'
    expect(getReleasedSalaryLocationBatch()).toBe(SALARY_LOCATION_BATCH_COUNT)
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
    process.env.SALARY_LOCATION_BATCH_SCHEDULE = '2026-12-10, 2026-12-20, not-a-date'
    expect(getReleasedSalaryLocationBatch(Date.parse('2026-12-09'))).toBe(1)
    expect(getReleasedSalaryLocationBatch(Date.parse('2026-12-15'))).toBe(2)
    expect(getReleasedSalaryLocationBatch(Date.parse('2026-12-21'))).toBe(3)
  })

  it('releases only curated city spellings', () => {
    process.env.SALARY_LOCATION_RELEASED_BATCH = '6'
    expect(isSalaryLocationReleased('GB', 'london')).toBe(true)
    expect(isSalaryLocationReleased('GB', 'london-area')).toBe(false)
    expect(isSalaryLocationReleased('GB', 'greater-london')).toBe(false)
    expect(isSalaryLocationReleased('US', 'london')).toBe(false) // a curated city of another country
  })
})

describe('salary location batches and the sitemap wave', () => {
  const wave = process.env.SITEMAP_WAVE
  afterEach(() => {
    if (wave === undefined) delete process.env.SITEMAP_WAVE
    else process.env.SITEMAP_WAVE = wave
  })

  it('releases nothing before wave 5, like the pSEO batches', () => {
    process.env.SITEMAP_WAVE = '4'
    expect(getReleasedSalaryLocationBatch()).toBe(0)
    expect(getReleasedSalaryLocationBatchNumbers()).toEqual([])
    expect(isSalaryLocationReleased('ES', null)).toBe(false)
    process.env.SITEMAP_WAVE = '5'
    expect(getReleasedSalaryLocationBatch()).toBe(1)
  })
})
