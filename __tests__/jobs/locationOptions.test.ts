import { countryOptions } from '../../lib/jobs/locationOptions'

describe('countryOptions', () => {
  it('always offers Spain, even when counts could not be read', () => {
    expect(countryOptions()).toContainEqual({ value: 'ES', label: 'Spain' })
  })

  it('adds other countries that have jobs, once each, by name', () => {
    const options = countryOptions([
      { code: 'ES', count: 37 },
      { code: 'PL', count: 9 },
      { code: 'IN', count: 4 },
      { code: 'JP', count: 0 },
    ])
    expect(options.filter((o) => o.value === 'ES')).toHaveLength(1)
    expect(options.slice(-2)).toEqual([{ value: 'IN', label: 'India' }, { value: 'PL', label: 'Poland' }])
    expect(options.some((o) => o.value === 'JP')).toBe(false)
  })
})
