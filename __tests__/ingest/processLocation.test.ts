import type { ScrapedJobInput } from '../../lib/ingest/types'

jest.mock('../../lib/prisma', () => ({ prisma: {} }))

import { processLocation } from '../../lib/ingest/index'

const job = (over: Partial<ScrapedJobInput>): ScrapedJobInput =>
  ({ externalId: 'x', title: 'Engineer', source: 'board:freehire', rawCompanyName: 'Acme', url: 'https://example.com/x', ...over }) as ScrapedJobInput

describe('processLocation country code', () => {
  it('still reads a country written at the end, unchanged', () => {
    expect(processLocation(job({ locationText: 'Paris, France', salaryCurrency: 'EUR' })).countryCode).toBe('FR')
    expect(processLocation(job({ locationText: 'Dublin, Ireland', salaryCurrency: 'EUR' })).countryCode).toBe('IE')
    expect(processLocation(job({ locationText: 'Zürich, Switzerland', salaryCurrency: 'CHF' })).countryCode).toBe('CH')
  })

  it('finds Germany and Austria from a state, which used to leave the job with no country', () => {
    expect(processLocation(job({ locationText: 'Nürnberg, Bayern', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Heidelberg, Baden-Württemberg', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Graz, Steiermark', salaryCurrency: 'EUR' })).countryCode).toBe('AT')
  })

  it('finds Switzerland from a canton or from the Swiss franc', () => {
    expect(processLocation(job({ locationText: 'Zürich, Kanton Zürich', salaryCurrency: 'CHF' })).countryCode).toBe('CH')
    expect(processLocation(job({ locationText: 'Dällikon', salaryCurrency: 'CHF' })).countryCode).toBe('CH')
  })

  it('reads a known city, or a national pay currency, for an on-site job with only a city', () => {
    expect(processLocation(job({ locationText: 'Munich', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Mitte, Berlin', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Hamburg, Hamburg', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Springfield', salaryCurrency: 'USD' })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'Irvine, California', salaryCurrency: 'USD' })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'Nellis AFB, NV, Nevada, United States', salaryCurrency: 'USD' })).countryCode).toBe('US')
  })

  it('does not guess from the euro, from a city that disagrees with the currency, or for a remote job', () => {
    expect(processLocation(job({ locationText: 'Kerestinec, HR', salaryCurrency: 'EUR' })).countryCode).toBeNull()
    // The euro alone names no country. (Schwetzingen, Rhein-Neckar-Kreis, the example here until 2026-11-25, is in
    // Germany, and its district now says so; see the missing_country cases below.)
    expect(processLocation(job({ locationText: 'Kerkrade-West, Zuidrand', salaryCurrency: 'EUR' })).countryCode).toBeNull()
    expect(processLocation(job({ locationText: 'Schwetzingen, Rhein-Neckar-Kreis', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Birmingham, Jefferson County', salaryCurrency: 'USD' })).countryCode).toBeNull()
    expect(processLocation(job({ locationText: 'Any Location / Remote', salaryCurrency: 'USD', isRemote: true })).countryCode).toBeNull()
  })

  it('keeps the city and the country found from its state, and leaves an unstated work type unknown', () => {
    const r = processLocation(job({ locationText: 'Nürnberg, Bayern', salaryCurrency: 'EUR' }))
    expect(r.countryCode).toBe('DE')
    expect(r.city).toBe('Nürnberg')
    expect(r.remoteMode).toBeNull()
  })
})

describe('processLocation work type', () => {
  // A place name alone was stored as on-site, so the description reader never marked such a job remote: a remote
  // "Software Architect" posting located "Germany" showed "Onsite" and had no TELECOMMUTE (2026-11-19 audit).
  it('does not turn a bare place name into on-site', () => {
    expect(processLocation(job({ locationText: 'Germany', salaryCurrency: 'EUR' })).remoteMode).toBeNull()
    expect(processLocation(job({ locationText: 'Austin, TX', salaryCurrency: 'USD' })).remoteMode).toBeNull()
  })

  it('still takes on-site, hybrid and remote from the source or the location wording', () => {
    expect(processLocation(job({ locationText: 'Austin, TX', workplaceType: 'onsite' })).remoteMode).toBe('onsite')
    expect(processLocation(job({ locationText: 'Austin, TX', workplaceType: 'hybrid' })).remoteMode).toBe('hybrid')
    expect(processLocation(job({ locationText: 'Austin, TX', isRemote: true })).remoteMode).toBe('remote')
    expect(processLocation(job({ locationText: 'Remote - US' })).remoteMode).toBe('remote')
  })
})

describe('processLocation: CA, DE and IN after a city are US states unless the city says otherwise', () => {
  it('stores "San Francisco, CA" and "Foster City, CA" as the US, not Canada (seen live 2026-11-09)', () => {
    expect(processLocation(job({ locationText: 'San Francisco, CA', salaryCurrency: 'USD' })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'San Francisco, CA', isRemote: true })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'Foster City, CA', salaryCurrency: 'USD', workplaceType: 'hybrid' })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'US-CA-Menlo Park', salaryCurrency: 'USD', workplaceType: 'hybrid' })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'Wilmington, DE', salaryCurrency: 'USD' })).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'Indianapolis, IN', salaryCurrency: 'USD' })).countryCode).toBe('US')
  })

  it('keeps Canada, Germany and India for their own cities, or when the pay currency agrees', () => {
    expect(processLocation(job({ locationText: 'Toronto, CA', salaryCurrency: 'CAD' })).countryCode).toBe('CA')
    expect(processLocation(job({ locationText: 'Montreal, CA' })).countryCode).toBe('CA')
    expect(processLocation(job({ locationText: 'Kitchener, CA', salaryCurrency: 'CAD' })).countryCode).toBe('CA')
    expect(processLocation(job({ locationText: 'Berlin, DE', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Frankfurt, DE', salaryCurrency: 'EUR' })).countryCode).toBe('DE')
    expect(processLocation(job({ locationText: 'Bangalore, IN', salaryCurrency: 'INR' })).countryCode).toBe('IN')
  })

  it('reads a city written alone as a city, so a remote Berlin job is German', () => {
    const r = processLocation(job({ locationText: 'Berlin', isRemote: true }))
    expect(r.countryCode).toBe('DE')
    expect(r.city).toBe('Berlin')
  })
})

describe('processLocation remote job country', () => {
  const remote = (locationText: string, salaryCurrency: string) => processLocation(job({ locationText, salaryCurrency, isRemote: true }))

  // 2026-11-19 audit: these remote jobs had a wrong or no country, so they were missing from the country and region
  // filters and their JobPosting applicantLocationRequirements were wrong.
  it('reads a country named anywhere in the text', () => {
    expect(remote('Remote from Spain', 'EUR').countryCode).toBe('ES')
    expect(remote('Remote (USA), strong preference for East Coast', 'USD').countryCode).toBe('US')
    expect(remote('Allentown, Pennsylvania', 'USD').countryCode).toBe('US')
    expect(remote('United States-Pennsylvania-Philadelphia', 'USD').countryCode).toBe('US')
  })

  it('reads a bare trailing CA as California with dollar pay, Canada otherwise', () => {
    expect(remote('Remote, CA', 'USD').countryCode).toBe('US')
    expect(remote('Remote, CA', 'CAD').countryCode).toBe('CA')
    expect(remote('Remote - Canada', 'CAD').countryCode).toBe('CA')
  })

  it('never takes a remote country from the pay currency alone, and keeps "Remote ..." out of the city', () => {
    expect(remote('Remote', 'USD').countryCode).toBeNull()
    expect(remote('Remote - EMEA', 'EUR').countryCode).toBeNull()
    expect(remote('Remote from Spain', 'EUR').city).toBeNull()
    expect(remote('Remote (USA), strong preference for East Coast', 'USD').city).toBeNull()
  })
})

// The missing_country quality check (2026-11-25, 1,485 listed jobs): real location texts from production that today's
// rules left with no country. Remote jobs still never take a country from a city or the pay currency.
describe('processLocation: places found by the missing_country check', () => {
  it.each([
    ['Lyon, Rhône-Alpes', 'EUR', 'onsite', 'FR'],
    ['Toulouse, Midi-Pyrénées', 'EUR', null, 'FR'],
    ["Aix-en-Provence, Provence-Alpes-Côtes d'Azur", 'EUR', 'hybrid', 'FR'],
    ['Bremen, Freie Hansestadt Bremen', 'EUR', 'onsite', 'DE'],
    ['Wien, Bundesland Wien', 'EUR', 'hybrid', 'AT'],
    ['Taufkirchen, München (Kreis)', 'EUR', 'onsite', 'DE'],
    ['Remote - Texas', 'USD', 'remote', 'US'],
    ['Remote - US: Select locations', 'USD', 'remote', 'US'],
    ['US: Washington Remote Worker', 'CAD', 'remote', 'US'],
    ['Nottingham,  ENG', 'GBP', 'onsite', 'GB'],
  ] as const)('%s (%s, %s) -> %s', (text, currency, mode, cc) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: mode })).countryCode).toBe(cc)
  })

  it.each([
    ['Remote', 'USD'],
    ['Remote / Worldwide', 'USD'],
    ['EMEA', 'EUR'],
    ['Canada; United States', 'USD'],
    // A US city alone is read only with dollar pay (owner's decision, 2026-12-10; below).
    ['Boston', 'EUR'],
    // A Canadian city alone is read only with Canadian-dollar pay (owner's decision, 2026-12-10; below).
    ['Montréal - Remote', 'USD'],
  ])('a remote job at "%s" (%s) still gets no country', (text, currency) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: 'remote' })).countryCode).toBeNull()
  })

  // Live, 2026-11-30 database audit (missing_country): places the rules did not read.
  it.each([
    ['Alhambra, CA', 'USD', 'remote', 'US'],
    ['Boston, MA 02129', 'USD', 'remote', 'US'],
    ['Remote - TX', 'USD', 'remote', 'US'],
    ['Remote (KY)', 'USD', 'remote', 'US'],
    ['Remote - FL; Remote - GA; Remote - PA', 'USD', 'remote', 'US'],
    ['Greater Hamburg Area', 'EUR', undefined, 'DE'],
    ['Greater Munich Metropolitan Area', 'EUR', undefined, 'DE'],
    ['Greater Dublin', 'EUR', 'hybrid', 'IE'],
  ] as const)('reads "%s" (%s, %s) as %s', (text, currency, mode, cc) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: mode })).countryCode).toBe(cc)
  })

  it.each([
    // A state code needs dollar pay: "CA" with Canadian dollars is Canada, with no pay it stays unknown.
    ['Alhambra, CA', null, null],
    ['Remote - TX', 'EUR', null],
    // A remote job at a US city alone is in the US when it pays in dollars (owner's decision, 2026-12-10), not otherwise.
    ['Chicago', 'USD', 'US'],
    ['Greater Chicago Area', 'USD', 'US'],
    ['Chicago', 'EUR', null],
  ] as const)('a remote job at "%s" (%s) gets %s', (text, currency, cc) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: 'remote' })).countryCode).toBe(cc)
  })

  // Live, 2026-12-04 database audit (missing_country, run 47376257429): a place the rules read, with a remote marker after it.
  it.each([
    ['Boston, MA / Remote', 'US'],
    ['Santa Monica, CA/Remote', 'US'],
    ['Long Beach, CA; Remote', 'US'],
    ['Boise, ID remote', 'US'],
    ['Atlanta, GA preferred, Remote', 'US'],
    ['San Jose, California or Remote', 'US'],
  ])('reads "%s" (USD, remote) as %s', (text, cc) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: 'USD', workplaceType: 'remote' })).countryCode).toBe(cc)
  })

  it('reads "Berlin/Remote" like "Berlin, Remote" (a known city, Germany, as today)', () => {
    expect(processLocation(job({ locationText: 'Berlin/Remote', salaryCurrency: 'EUR', workplaceType: 'remote' })).countryCode).toBe('DE')
  })

  // Live, 2026-12-07 database audit (missing_country, run 47855265927): several US places each with its state, or a state
  // by name. One of them alone ("Long Beach, CA; Remote", "Remote - TX") was already read as US.
  it.each([
    'Mojave, CA; Long Beach, CA; El Segundo, CA; Remote',
    'Mojave, CA; Long Beach, CA; El Segundo, CA; or Remote',
    'Folsom, CA; Reno, NV; Long Beach, CA; Huntsville, AL; Remote',
    'Remote; Long Beach, CA; Houston, TX; San Diego, CA; Denver, CO',
    'Raleigh, NC / New York, NY / Remote',
    'Crystal Lake IL, Chicago IL, Naperville  IL',
    'Texas',
    'California',
    'Connecticut',
  ])('reads "%s" (USD, remote) as US', (text) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: 'USD', workplaceType: 'remote' })).countryCode).toBe('US')
  })

  it.each([
    // Georgia is also a country; a place outside the US still leaves the list unread. ("Remote - CA; Remote - Chicago;
    // Remote - FL" is now in the US: Chicago is a US city, owner's decision of 2026-12-10.)
    ['Remote - Georgia', 'USD'],
    ['London, ON; Toronto, ON', 'USD'],
    ['Mojave, CA; Long Beach, CA', 'EUR'],
    ['Texas', 'EUR'],
  ])('a remote job at "%s" (%s) still gets no country', (text, currency) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: 'remote' })).countryCode).toBeNull()
  })

  it.each(['Boston - Remote', 'NYC or Remote'])('a remote job at "%s" (a city alone, paid in USD) is in the US', (text) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: 'USD', workplaceType: 'remote' })).countryCode).toBe('US')
  })
})


// On-site, hybrid and unknown jobs in European cities the city list lacked, paid in euros (which names no country), had no
// country: Aachen, Eindhoven Area, Amersfoort, Antwerp, Düsseldorf, Alicante and Pasching at the 2026-12-09 database audit
// (10 of the 95 counted by missing_country).
describe('processLocation: European cities found by the missing_country check', () => {
  it.each([
    ['Aachen', 'hybrid', 'DE'],
    ['Düsseldorf', 'onsite', 'DE'],
    ['Eindhoven Area', 'hybrid', 'NL'],
    ['Amersfoort', undefined, 'NL'],
    ['Antwerp', 'hybrid', 'BE'],
    ['Alicante', 'hybrid', 'ES'],
    ['Pasching', undefined, 'AT'],
  ] as const)('"%s" (%s, EUR) is in %s', (text, workplaceType, country) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: 'EUR', workplaceType })).countryCode).toBe(country)
  })

  it('a remote job in one of these cities still gets no country from the city', () => {
    expect(processLocation(job({ locationText: 'Aachen', salaryCurrency: 'EUR', workplaceType: 'remote' })).countryCode).toBeNull()
  })

  it('a city whose country disagrees with the pay currency still gets none', () => {
    expect(processLocation(job({ locationText: 'Antwerp', salaryCurrency: 'USD', workplaceType: 'onsite' })).countryCode).toBeNull()
  })
})

// Owner's decision, 2026-12-10: a remote job paid in US dollars whose location names only US cities is in the US. About 35
// of the 101 jobs counted by missing_country at the 2026-12-10 quality snapshot, from the 2026-12-09 database audit.
describe('processLocation: remote jobs at US cities, paid in USD', () => {
  it.each([
    'Boston or Remote',
    'Palo Alto',
    'Denver',
    'San Francisco Bay Area',
    'Chicago - Remote',
    'Remote: New York City',
    'Remote, New York City, or Oakland',
    'Denver Metropolitan Area',
    'Remote - DC; Remote - NJ; Remote - NYC; Remote - SF Bay Area; Remote - VA',
    'Remote - CA; Remote - Chicago; Remote - FL',
  ])('"%s" is in the US', (text) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: 'USD', workplaceType: 'remote' })).countryCode).toBe('US')
  })

  it.each([
    ['Boston or Remote', 'EUR'],
    ['Boston or Remote', null],
    // A city the lookup places elsewhere (Birmingham, England) is not read as a US city.
    ['Birmingham', 'USD'],
    // A place we cannot read keeps the job out.
    ['Albany, New York Metropolitan Area', 'USD'],
    ['San Francisco Bay Area or Remote (West Coast)', 'USD'],
    ['Remote', 'USD'],
  ] as const)('"%s" (%s) still gets no country', (text, currency) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: 'remote' })).countryCode).toBeNull()
  })
})


// Live, 2026-12-10 database audit (missing_country, 68 left): US places written in forms the rules did not read, and a
// Canadian postal code.
describe('processLocation: US places in other forms, and a Canadian postal code', () => {
  it.each([
    ['North East USA', 'USD', 'remote', 'US'],
    ['Remote (Central US)', 'USD', 'remote', 'US'],
    ['Remote, Maryland; Remote, Virginia; Remote, Washington D.C.', 'USD', 'remote', 'US'],
    ['Alhambra, Los Angeles County', 'USD', 'remote', 'US'],
    ['Glendale, Maricopa County', 'USD', 'remote', 'US'],
    ['(Multiple States)', 'USD', 'remote', 'US'],
    ['Waterloo, ON, CA, N2V 1C6', 'CAD', 'remote', 'CA'],
  ] as const)('"%s" (%s, %s) is in %s', (text, currency, mode, cc) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: mode })).countryCode).toBe(cc)
  })

  it.each([
    // A county, or "multiple states", says the US only with dollar pay.
    ['Alhambra, Los Angeles County', 'EUR'],
    ['(Multiple States)', null],
    // "West Virginia" is a state, and "East Timor" a country: only a direction right before US or USA is dropped.
    ['East Timor', 'USD'],
  ] as const)('"%s" (%s) still gets no US', (text, currency) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: 'remote' })).countryCode).not.toBe('US')
  })
})

// Owner's decision, 2026-12-10: the same rule for Canada. A remote job paid in Canadian dollars whose location names only
// Canadian cities is in Canada ("Montreal", "Montréal - Remote", "Remote or Mississauga" at the 2026-12-10 database audit).
describe('processLocation: remote jobs at Canadian cities, paid in CAD', () => {
  it.each(['Montreal', 'Montréal - Remote', 'Remote or Mississauga', 'Toronto or Remote'])('"%s" is in Canada', (text) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: 'CAD', workplaceType: 'remote' })).countryCode).toBe('CA')
  })

  it.each([
    ['Remote or Mississauga', 'USD'],
    ['Remote or Mississauga', null],
    // A US city with Canadian-dollar pay is neither rule's.
    ['Boston or Remote', 'CAD'],
    // Hamilton is also in New Zealand, Bermuda and Ohio: not in the city lookup, so no country.
    ['Hamilton, Remote', 'CAD'],
  ] as const)('"%s" (%s) still gets no Canada', (text, currency) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: 'remote' })).countryCode).not.toBe('CA')
  })
})


// Live, 2026-12-13 database audit (missing_country, 61): places written with "Metro", "(HQ)", underscores or "within the
// UK", two US cities the lookup lacked, and LinkedIn's area names paid in another country's currency.
describe('processLocation: metro, HQ, underscores, "within the UK" and LinkedIn area names', () => {
  it.each([
    ['Remote - DC; Remote - NJ Metro; Remote - NYC; Remote - SF Bay Area; Remote - VA Metro', 'USD', 'remote', 'US'],
    ['Framingham, Massachusetts (HQ)', 'USD', 'remote', 'US'],
    ['Los Angeles_California , Minneapolis_MN, Santa Monica_CA, Tulsa_Oklahoma', 'USD', 'remote', 'US'],
    ['Santa Clara, or Remote', 'USD', 'remote', 'US'],
    ['Fort Myers', 'USD', 'remote', 'US'],
    ['London or remote within the UK', 'GBP', 'remote', 'GB'],
    // LinkedIn names a metropolitan area after its city: "Greater Sydney Area" is Sydney, Australia, whatever the pay.
    ['Greater Sydney Area', 'USD', undefined, 'AU'],
    ['Greater Melbourne Area', 'USD', 'hybrid', 'AU'],
    ['Greater Vancouver Metropolitan Area', 'USD', undefined, 'CA'],
    ['Greater Ottawa Metropolitan Area', 'USD', undefined, 'CA'],
  ] as const)('"%s" (%s, %s) is in %s', (text, currency, mode, cc) => {
    expect(processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: mode })).countryCode).toBe(cc)
  })

  it.each([
    // A city alone whose country disagrees with the pay still gets none: only LinkedIn's area names override the currency.
    ['Vancouver', 'USD', 'onsite'],
    ['Antwerp', 'USD', 'onsite'],
    // A remote job at a LinkedIn area is still read only by the remote rules.
    ['Greater Sydney Area', 'USD', 'remote'],
  ] as const)('"%s" (%s, %s) keeps its old reading', (text, currency, mode) => {
    const r = processLocation(job({ locationText: text, salaryCurrency: currency, workplaceType: mode })).countryCode
    expect(r === null || r === 'CA').toBe(true)
  })
})

// 2026-12-16 quality snapshot (missing_country): Acquia's Greenhouse board writes "Remote-United-States", one hyphenated
// word, so no country was read.
describe('a location written as one hyphenated word', () => {
  it.each([
    ['Remote-United-States', 'USD', 'US'],
    ['Remote-US', 'USD', 'US'],
    ['Remote-Canada', 'CAD', 'CA'],
    ['Hybrid-Germany', 'EUR', 'DE'],
  ])('reads "%s" (%s) as %s', (locationText, salaryCurrency, cc) => {
    expect(processLocation(job({ locationText, salaryCurrency, source: 'ats:greenhouse' })).countryCode).toBe(cc)
  })

  it('still gives no country to a hyphenated region', () => {
    expect(processLocation(job({ locationText: 'Remote-Worldwide', salaryCurrency: 'USD' })).countryCode).toBeNull()
    expect(processLocation(job({ locationText: 'Remote-Europe', salaryCurrency: 'EUR' })).countryCode).toBeNull()
  })
})

// 2026-12-26 database audit (missing_country): a remote job at "taiwan" had no country, and an on-site job at
// "Taipei, Taiwan" paid in dollars was read as the US. Taiwan is not a UN member state, so no country table named it.
describe('Taiwan', () => {
  it.each([
    ['taiwan', 'USD', 'remote'],
    ['Taipei, Taiwan', 'USD', 'onsite'],
    ['Taiwan', 'TWD', 'onsite'],
    ['Remote - Taiwan', undefined, 'remote'],
  ])('reads "%s" (%s, %s) as Taiwan', (locationText, salaryCurrency, workplaceType) => {
    expect(processLocation(job({ locationText, salaryCurrency, workplaceType } as Partial<ScrapedJobInput>)).countryCode).toBe('TW')
  })
})

// 2026-12-28 database audit (missing_country): places the lookups did not know.
describe('more places read (2026-12-28)', () => {
  it.each([
    // The UN writes "Türkiye", so "Turkey" was in no country table.
    ['Turkey', 'EUR', 'remote', 'TR'],
    ['Remote - Turkey', 'USD', 'remote', 'TR'],
    // On-site and hybrid jobs at cities the lookup did not have.
    ['Köln', 'EUR', 'hybrid', 'DE'],
    ['Cologne', 'EUR', 'onsite', 'DE'],
    ['Dortmund (DE)', 'EUR', undefined, 'DE'],
    ['Salzburg, Land Salzburg', 'EUR', 'hybrid', 'AT'],
    ['Limassol, Limassol', 'EUR', 'hybrid', 'CY'],
    ['Brussels', 'EUR', undefined, 'BE'],
    ['Dublin (NOCC)', 'EUR', 'hybrid', 'IE'],
    // A region of the US after "US", and "anywhere in the US".
    ['Remote - US Central', 'USD', 'remote', 'US'],
    ['Anywhere in the US- Remote', 'USD', 'remote', 'US'],
  ])('reads "%s" (%s, %s) as %s', (locationText, salaryCurrency, workplaceType, cc) => {
    expect(processLocation(job({ locationText, salaryCurrency, workplaceType } as Partial<ScrapedJobInput>)).countryCode).toBe(cc)
  })

  it('still gives a remote job at a city outside the US and Canada no country', () => {
    expect(processLocation(job({ locationText: 'Brussels', salaryCurrency: 'EUR', workplaceType: 'remote' } as Partial<ScrapedJobInput>)).countryCode).toBeNull()
    expect(processLocation(job({ locationText: 'Anywhere', salaryCurrency: 'USD', workplaceType: 'remote' } as Partial<ScrapedJobInput>)).countryCode).toBeNull()
    // A state code in the bracket is not the city's country.
    expect(processLocation(job({ locationText: 'Paris (TX)', workplaceType: 'onsite' } as Partial<ScrapedJobInput>)).countryCode).not.toBe('FR')
  })
})

// 2027-01-01 quality snapshot (missing_country): US states joined by "&" or with a regional word before them, and
// "<country> Office".
describe('more places read (2027-01-01)', () => {
  it.each([
    ['Minnesota & Wisconsin', 'USD', 'remote', 'US'],
    ['Northern California', 'USD', 'remote', 'US'],
    ['Upstate New York', 'USD', 'remote', 'US'],
    ['Singapore Office', 'SGD', 'hybrid', 'SG'],
  ])('reads "%s" (%s, %s) as %s', (locationText, salaryCurrency, workplaceType, cc) => {
    expect(processLocation(job({ locationText, salaryCurrency, workplaceType } as Partial<ScrapedJobInput>)).countryCode).toBe(cc)
  })

  it('still needs dollar pay for states, and leaves a state that starts with a direction as it is', () => {
    expect(processLocation(job({ locationText: 'Northern California', salaryCurrency: 'EUR', workplaceType: 'remote' } as Partial<ScrapedJobInput>)).countryCode).toBeNull()
    expect(processLocation(job({ locationText: 'North Carolina', salaryCurrency: 'USD', workplaceType: 'remote' } as Partial<ScrapedJobInput>)).countryCode).toBe('US')
    expect(processLocation(job({ locationText: 'Georgia & Armenia', salaryCurrency: 'USD', workplaceType: 'remote' } as Partial<ScrapedJobInput>)).countryCode).toBeNull()
  })
})
