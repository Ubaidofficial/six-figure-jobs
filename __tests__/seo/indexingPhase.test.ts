import {
  ALWAYS_INDEXABLE_HUBS,
  PHASE_1_COUNTRY_CODES,
  PHASE_1_ENABLED_SITEMAP_FAMILIES,
  PHASE_1_ROLE_SLUGS,
  __resetIndexingPhaseCacheForTests,
  buildPhase1SilencedSitemapResponse,
  getIndexingPhase,
  isPhase1,
  isPhase2OrLater,
  isPhaseIndexable,
  isSitemapFamilyEnabled,
} from '../../lib/seo/indexingPhase'

const originalEnv = process.env.INDEXING_PHASE

function setPhase(value: string | undefined) {
  if (value === undefined) {
    delete process.env.INDEXING_PHASE
  } else {
    process.env.INDEXING_PHASE = value
  }
  __resetIndexingPhaseCacheForTests()
}

afterEach(() => {
  setPhase(originalEnv)
})

describe('getIndexingPhase', () => {
  it('defaults to phase 1 when INDEXING_PHASE is unset or invalid', () => {
    setPhase(undefined)
    expect(getIndexingPhase()).toBe(1)
    setPhase('garbage')
    expect(getIndexingPhase()).toBe(1)
  })

  it('reads phase 2 and 3 from env', () => {
    setPhase('2')
    expect(getIndexingPhase()).toBe(2)
    setPhase('3')
    expect(getIndexingPhase()).toBe(3)
  })
})

describe('isSitemapFamilyEnabled', () => {
  it('allows only the enabled families in phase 1', () => {
    setPhase('1')
    for (const family of PHASE_1_ENABLED_SITEMAP_FAMILIES) {
      expect(isSitemapFamilyEnabled(family)).toBe(true)
    }
    expect(isSitemapFamilyEnabled('sitemap-city')).toBe(false)
    expect(isSitemapFamilyEnabled('sitemap-skills')).toBe(false)
  })

  it('allows everything in phase 2', () => {
    setPhase('2')
    expect(isSitemapFamilyEnabled('sitemap-city')).toBe(true)
    expect(isSitemapFamilyEnabled('sitemap-skills')).toBe(true)
    expect(isSitemapFamilyEnabled('something-arbitrary')).toBe(true)
  })
})

describe('isPhaseIndexable', () => {
  it('always allows pillar hubs', () => {
    setPhase('1')
    for (const hub of ALWAYS_INDEXABLE_HUBS) {
      expect(isPhaseIndexable({ pathname: hub })).toBe(true)
    }
  })

  it('allows top role salary guides without country', () => {
    setPhase('1')
    for (const role of PHASE_1_ROLE_SLUGS) {
      expect(isPhaseIndexable({ roleSlug: role })).toBe(true)
    }
    expect(isPhaseIndexable({ roleSlug: 'rust-engineer' })).toBe(false)
  })

  it('allows role × country only when both are allowlisted', () => {
    setPhase('1')
    expect(isPhaseIndexable({ roleSlug: 'software-engineer', countryCode: 'US' })).toBe(true)
    expect(isPhaseIndexable({ roleSlug: 'software-engineer', countryCode: 'JP' })).toBe(false)
    expect(isPhaseIndexable({ roleSlug: 'rust-engineer', countryCode: 'US' })).toBe(false)
  })

  it('unlocks allowlisted country pages in phase 1, and only those', () => {
    setPhase('1')
    for (const code of ['US', 'GB', 'CA', 'DE', 'AU']) {
      expect(isPhaseIndexable({ pageType: 'country', countryCode: code })).toBe(true)
    }
    expect(isPhaseIndexable({ pageType: 'country', countryCode: 'NL' })).toBe(false)
    expect(isPhaseIndexable({ pageType: 'country', countryCode: null })).toBe(false)
  })

  it('does not unlock other page types just because the country is allowlisted', () => {
    setPhase('1')
    expect(isPhaseIndexable({ countryCode: 'US', pathname: '/jobs/location/united-states/some-city' })).toBe(false)
    expect(isPhaseIndexable({ roleSlug: 'rust-engineer', countryCode: 'US' })).toBe(false)
  })

  it('unlocks salary pages for any role in a released batch: Spain by default (owner, 2026-12-05)', () => {
    setPhase('1')
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
    const salary = (countryCode: string, roleSlug: string | null, citySlug: string | null = null) =>
      isPhaseIndexable({ pageType: 'salary-location', roleSlug, countryCode, citySlug })
    expect(salary('ES', 'seo-manager')).toBe(true)
    expect(salary('es', 'software-engineer', 'madrid')).toBe(true)
    expect(salary('ES', 'seo-manager', 'madrid-area')).toBe(false) // only curated cities
    expect(salary('FR', 'seo-manager')).toBe(false) // batch 2, not released
    expect(salary('ES', null)).toBe(false)
    expect(salary('ES', 'other')).toBe(false) // the catch-all role (was live as "Other Salary in Spain")
    // Already indexable before the batches: Phase 1 role x Phase 1 country.
    expect(salary('US', 'software-engineer')).toBe(true)
    // Other page types in Spain stay closed.
    expect(isPhaseIndexable({ roleSlug: 'seo-manager', countryCode: 'ES' })).toBe(false)
    expect(isPhaseIndexable({ pageType: 'country', countryCode: 'ES' })).toBe(false)

    process.env.SALARY_LOCATION_RELEASED_BATCH = '2'
    expect(salary('FR', 'seo-manager')).toBe(true)
    expect(salary('FR', 'seo-manager', 'paris')).toBe(false) // French city pages are batch 5
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
  })

  it('releases a city salary hub with its country\'s city pages, curated cities only', () => {
    setPhase('1')
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
    const hub = (countryCode: string, citySlug: string | null) => isPhaseIndexable({ pageType: 'salary-city', countryCode, citySlug })
    expect(hub('ES', 'madrid')).toBe(true)
    expect(hub('ES', 'valencia')).toBe(false) // not curated
    expect(hub('ES', null)).toBe(false)
    expect(hub('GB', 'london')).toBe(false) // batch 5
    process.env.SALARY_LOCATION_RELEASED_BATCH = '5'
    expect(hub('GB', 'london')).toBe(true)
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
  })

  it('in phase 1 indexes a country salary hub only once its country pages are released (every other country: batch 7)', () => {
    setPhase('1')
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
    const hub = (countryCode: string) => isPhaseIndexable({ pageType: 'salary-country', countryCode })
    expect(hub('ES')).toBe(true)
    expect(hub('GB')).toBe(false) // batch 2
    expect(hub('IN')).toBe(false) // batch 7
    process.env.SALARY_LOCATION_RELEASED_BATCH = '7'
    expect(hub('GB')).toBe(true)
    expect(hub('IN')).toBe(true)
    expect(isPhaseIndexable({ pageType: 'salary-city', countryCode: 'IN', citySlug: 'bangalore' })).toBe(false) // batch 8
    delete process.env.SALARY_LOCATION_RELEASED_BATCH
  })

  it('allows everything in phase 2+', () => {
    setPhase('2')
    expect(isPhaseIndexable({ roleSlug: 'anything', countryCode: 'JP' })).toBe(true)
    expect(isPhaseIndexable({ pathname: '/some/random/page' })).toBe(true)
  })
})

describe('phase 1 allowlists are non-empty', () => {
  it('role allowlist has at least 5 entries', () => {
    expect(PHASE_1_ROLE_SLUGS.size).toBeGreaterThanOrEqual(5)
  })
  it('country allowlist covers the major tech markets', () => {
    for (const cc of ['US', 'GB', 'CA', 'DE', 'AU']) {
      expect(PHASE_1_COUNTRY_CODES.has(cc)).toBe(true)
    }
  })
  it('hub set includes the homepage', () => {
    expect(ALWAYS_INDEXABLE_HUBS.has('/')).toBe(true)
  })
})

describe('buildPhase1SilencedSitemapResponse', () => {
  it('returns 200 OK with an empty urlset and phase headers', async () => {
    setPhase('1')
    const res = buildPhase1SilencedSitemapResponse('sitemap-city')
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Indexing-Phase')).toBe('1')
    expect(res.headers.get('X-Indexing-Phase-Silenced')).toBe('1')
    const body = await res.text()
    expect(body).toContain('<urlset')
    expect(body).toContain('sitemap-city silenced')
    expect(body).not.toContain('<url>')
  })
})

describe('isPhase1 / isPhase2OrLater convenience helpers', () => {
  it('reflects the current phase', () => {
    setPhase('1')
    expect(isPhase1()).toBe(true)
    expect(isPhase2OrLater()).toBe(false)
    setPhase('2')
    expect(isPhase1()).toBe(false)
    expect(isPhase2OrLater()).toBe(true)
  })
})
