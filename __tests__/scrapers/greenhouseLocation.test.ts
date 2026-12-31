jest.mock('../../lib/prisma', () => ({ prisma: {} }))
import { processLocation } from '../../lib/ingest/index'
import { greenhouseLocationText } from '../../lib/scrapers/ats/greenhouse'

// Live, 2026-12-15 database audit (run 49567645651): 136 listed Greenhouse jobs had no country. Their `location.name` was a
// bare "Remote" or "Hybrid", while the board's `offices` said where: "Remote US", "Remote / USA", "Amsterdam, Netherlands".
const job = (location: string | null, offices: Array<{ name?: string; location?: string | null }>) => ({ location: location == null ? undefined : { name: location }, offices })

describe('greenhouseLocationText: the office says where a bare "Remote" or "Hybrid" job is', () => {
  it.each([
    [job('Remote', [{ name: 'Remote US', location: 'Remote US' }]), 'Remote US', 'US'],
    [job('Remote', [{ name: 'Remote', location: 'USA' }]), 'Remote - USA', 'US'],
    [job('Remote', [{ name: 'Remote DC', location: 'Washington, District of Columbia, United States' }, { name: 'Remote - United States' }]), 'Remote DC', 'US'],
    [job('Hybrid', [{ name: 'Amsterdam, Netherlands' }]), 'Hybrid - Amsterdam, Netherlands', 'NL'],
    [job('Hybrid', [{ name: 'Remote Sweden', location: 'Örebro, Sweden' }]), 'Hybrid - Örebro, Sweden', 'SE'],
  ])('%j -> "%s" (%s)', (j, text, cc) => {
    expect(greenhouseLocationText(j)).toBe(text)
    expect(processLocation({ locationText: text, workplaceType: /^hybrid/i.test(text) ? 'hybrid' : 'remote' } as never).countryCode).toBe(cc)
  })

  it.each([
    // Offices in two countries, offices with no country, or none: the location stays as the board gives it.
    [job('Hybrid', [{ name: 'Lisbon, Portugal', location: 'Lisboa, Lisboa, Portugal' }, { name: 'London, United Kingdom' }]), 'Hybrid'],
    [job('Remote', [{ name: 'Remote', location: 'Remote' }]), 'Remote'],
    [job('Remote', [{ name: 'Any Office or Remote' }]), 'Remote'],
    [job('Remote', []), 'Remote'],
    // A location that already names a place is left alone, whatever the offices say.
    [job('Remote, Georgia', [{ name: 'Remote - Georgia', location: 'Georgia, United States' }]), 'Remote, Georgia'],
    [job('San Francisco, CA', [{ name: 'NYHQ', location: 'New York, NY, United States' }]), 'San Francisco, CA'],
    // A city alone in an office (an employer's address) never places a remote job.
    [job('Remote', [{ name: 'Atlanta, GA', location: 'Atlanta, Georgia' }]), 'Remote'],
    [job(null, []), null],
  ])('%j stays "%s"', (j, text) => {
    expect(greenhouseLocationText(j)).toBe(text)
  })
})

// 2026-12-15 database audit: a remote location that states no country takes the office's too.
describe('greenhouseLocationText: a remote location with no country', () => {
  it.each([
    [job('Pacific Time Zone (Remote)', [{ name: 'United States (Remote)', location: 'California, United States' }]), 'United States (Remote)', 'US'],
    // Read as the UK from its own text since "anywhere" is a filler word (2026-12-28), so no office is appended.
    [job('Anywhere UK; EMEA', [{ name: 'United Kingdom', location: 'London, Greater London, England, United Kingdom' }]), 'Anywhere UK; EMEA', 'GB'],
  ])('%j -> "%s" (%s)', (j, text, cc) => {
    expect(greenhouseLocationText(j)).toBe(text)
    expect(processLocation({ locationText: text, workplaceType: 'remote' } as never).countryCode).toBe(cc)
  })

  it.each([
    // A remote location that already states a country, or several, keeps it.
    [job('Remote - Canada', [{ name: 'Remote US' }]), 'Remote - Canada'],
    [job('Remote, Canada; Remote, United States', [{ name: 'United States of America' }]), 'Remote, Canada; Remote, United States'],
    // Georgia, the state or the country, stays unread.
    [job('Remote, Georgia', [{ name: 'Remote - Georgia', location: 'Georgia, United States' }]), 'Remote, Georgia'],
    // No remote word: a place the rules read without the offices.
    [job('San Francisco, CA', [{ name: 'Remote US' }]), 'San Francisco, CA'],
  ])('%j stays "%s"', (j, text) => {
    expect(greenhouseLocationText(j)).toBe(text)
  })
})

