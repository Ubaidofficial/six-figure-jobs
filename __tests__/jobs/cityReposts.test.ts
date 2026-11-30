import { cityRepostKey, cityRepostsToDrop, type CityRepostCandidate } from '../../lib/jobs/cityReposts'

// Live on 2026-11-30: Jobgether's "Creative Director (Video Ads)" as six job pages, one per city, each with its own
// Lever posting, the same pay and country, and the same text but for the city in the partner intro.
const intro = (city: string) =>
  `<p>This position is listed on behalf of a partner company, who manages all applications and next steps. Our partner is looking for a Creative Director (Video Ads) based in ${city}.</p>`
const body =
  '<p>We are looking for a strategic and hands-on creative leader to build and scale a high-performing video advertising operation.</p><p>Accountabilities:</p><ul><li>Lead creative strategy across TikTok, Meta, YouTube and CTV.</li></ul>'

const copy = (externalId: string, city: string, over: Partial<CityRepostCandidate> = {}): CityRepostCandidate => ({
  externalId,
  company: 'Jobgether',
  title: `Creative Director (Video Ads) - Remote (${city})`,
  countryCode: 'US',
  descriptionHtml: intro(city) + body,
  postedAt: new Date('2026-11-30T10:00:00Z'),
  ...over,
})

const ids = (jobs: CityRepostCandidate[]) => jobs.map((j) => j.externalId).sort()

describe('cityRepostsToDrop', () => {
  it('keeps one of the copies of a job posted once per city, and drops the rest', () => {
    const jobs = ['San Francisco Bay Area', 'San Diego', 'Chicago', 'Los Angeles', 'New York'].map((city, i) => copy(`jobgether_${i}`, city))
    expect(ids(cityRepostsToDrop(jobs))).toEqual(['jobgether_1', 'jobgether_2', 'jobgether_3', 'jobgether_4'])
  })

  it('keeps the first posted copy, else the lowest external id, whatever the order they arrive in', () => {
    const later = copy('jobgether_a', 'Boston', { postedAt: new Date('2026-11-30T12:00:00Z') })
    const first = copy('jobgether_z', 'Chicago', { postedAt: new Date('2026-11-30T09:00:00Z') })
    expect(ids(cityRepostsToDrop([later, first]))).toEqual(['jobgether_a'])
    expect(ids(cityRepostsToDrop([first, later]))).toEqual(['jobgether_a'])
    const b = copy('jobgether_b', 'Boston')
    const a = copy('jobgether_a', 'Chicago')
    expect(ids(cityRepostsToDrop([b, a]))).toEqual(['jobgether_b'])
  })

  it('reads the city in a title without a dash, "ETL Developer Remote (Atlanta)"', () => {
    const etl = (id: string, city: string) =>
      copy(id, city, { title: `ETL Developer Remote (${city})`, descriptionHtml: `Our partner is looking for an ETL Developer based in ${city}. ${body}` })
    expect(ids(cityRepostsToDrop([etl('e1', 'Atlanta'), etl('e2', 'Boston')]))).toEqual(['e2'])
  })

  it('keeps copies for different countries: each names a different eligible country ("Head of Growth", 24 countries)', () => {
    const estonia = copy('g1', 'Estonia', { countryCode: 'EE' })
    const denmark = copy('g2', 'Denmark', { countryCode: 'DK' })
    expect(cityRepostsToDrop([estonia, denmark])).toEqual([])
  })

  it('keeps copies whose text differs beyond the city, and different titles', () => {
    const longer = copy('c2', 'Boston', { descriptionHtml: intro('Boston') + body + '<p>Benefits: a yearly creative budget.</p>' })
    const other = copy('c3', 'Chicago', { title: 'Creative Director (Brand) - Remote (Chicago)' })
    expect(cityRepostsToDrop([copy('c1', 'San Diego'), longer, other])).toEqual([])
  })

  it('leaves other companies alone, and a job without a country', () => {
    expect(cityRepostsToDrop([copy('o1', 'Boston', { company: 'Acme' }), copy('o2', 'Chicago', { company: 'Acme' })])).toEqual([])
    expect(cityRepostKey(copy('n1', 'Boston', { countryCode: null }))).toBeNull()
  })
})
