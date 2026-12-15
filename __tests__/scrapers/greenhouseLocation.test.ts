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
    [job('Remote', [{ name: 'Remote DC', location: 'Washington, District of Columbia, United States' }, { name: 'Remote - United States' }]), 'Remote - United States', 'US'],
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
