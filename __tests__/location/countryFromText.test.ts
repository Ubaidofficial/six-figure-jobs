import { countryFromText } from '@/lib/location/jobLocation'

describe('countryFromText', () => {
  it('reads New Mexico as the US state, not Mexico', () => {
    expect(countryFromText('Santa Fe, New Mexico')).toBe('US')
    expect(countryFromText('Albuquerque, New Mexico, United States')).toBe('US')
    expect(countryFromText('Mexico City, Mexico')).toBe('MX')
  })
  it('knows native names for the Netherlands and Austria', () => {
    expect(countryFromText('Delft, Zuid-Holland, Nederland')).toBe('NL')
    expect(countryFromText('Stockerau, Niederösterreich, Österreich')).toBe('AT')
  })
  it('still reads the plain cases and stays quiet when unsure', () => {
    expect(countryFromText('Dublin, Ireland')).toBe('IE')
    expect(countryFromText('London, UK')).toBe('GB')
    expect(countryFromText('Ghent')).toBeNull()
  })
})

// Found by the missing_country quality check (2026-11-25).
describe('countryFromText: remote jobs that name a place', () => {
  it('reads a state after "Remote" as its country', () => {
    expect(countryFromText('Remote - Texas')).toBe('US')
    expect(countryFromText('Remote, Florida')).toBe('US')
    expect(countryFromText('Ontario - Remote')).toBe('CA')
  })
  it('reads a country before a colon', () => {
    expect(countryFromText('Remote - US: Select locations')).toBe('US')
    expect(countryFromText('US: Washington Remote Worker')).toBe('US')
    expect(countryFromText('Remote - Canada: Select locations')).toBe('CA')
  })
  it('reads "ENG" as England', () => {
    expect(countryFromText('Nottingham,  ENG')).toBe('GB')
  })
  it('still says nothing for a bare state, an ambiguous name, or several countries', () => {
    expect(countryFromText('California')).toBeNull()
    expect(countryFromText('Remote - Georgia')).toBeNull()
    expect(countryFromText('Canada; United States')).toBeNull()
    expect(countryFromText('Remote')).toBeNull()
  })
})

// Live, 2026-12-02 database audit (missing_country, run 46831029770).
describe('countryFromText: work words, US coasts and more country names', () => {
  it.each([
    ['Florida remote work', 'US'],
    ['Remote/Home Colorado', 'US'],
    ['TN - Tennessee - Field', 'US'],
    ['Remote USA East Coast', 'US'],
    ['Remote - US East', 'US'],
    ['US West Coast', 'US'],
    ['Remote: West Coast US', 'US'],
    ['Chicago, Illinois; Remote: Midwest US', 'US'],
    ['Remote - Vietnam', 'VN'],
    ['Luxemburg, Luxemburg', 'LU'],
    ['Calgary, AB, CAN', 'CA'],
    ['KOHO (CAN)', 'CA'],
  ])('reads "%s" as %s', (text, cc) => {
    expect(countryFromText(text)).toBe(cc)
  })

  it.each(['Can be remote', 'West Virginia', 'Georgia', 'Boston or Remote', 'Texas'])('still reads nothing in "%s"', (text) => {
    expect(countryFromText(text)).toBeNull()
  })

  it('keeps names that start with a direction', () => {
    expect(countryFromText('Remote - North Carolina')).toBe('US')
    expect(countryFromText('Johannesburg, South Africa')).toBe('ZA')
  })
})

// Live, 2026-12-06 quality snapshot (missing_country, jobicy): "Account Director Dubai" at "UAE" had no country.
describe('countryFromText: UAE and KSA', () => {
  it.each([
    ['UAE', 'AE'],
    ['U.A.E.', 'AE'],
    ['Remote - UAE', 'AE'],
    ['KSA', 'SA'],
    ['Riyadh, KSA', 'SA'],
  ])('reads "%s" as %s', (text, cc) => {
    expect(countryFromText(text)).toBe(cc)
  })
})
