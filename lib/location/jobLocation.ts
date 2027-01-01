// What a job's place looks like to a reader: one text, plus the parts (city, region, country) a page can link and flag.
//
// The stored fields are patchy (see CHANGELOG): countryCode is empty for a third of live jobs, stateCode for all of
// them, and locationRaw is whatever the employer typed. So this reads the structured fields first and only then the
// text of locationRaw, and only where the text is unambiguous (a country name, or a state/province/Land that belongs to
// exactly one country). When unsure it says less instead of guessing.
import { CITY_TARGETS, STATE_TARGETS } from '../seo/pseoTargets'
import { countryName, normalizeCountryCode, COUNTRY_NAMES } from './country'
import { UN_MEMBER_STATES } from './worldwideCountries'

type Region = { name: string; codes?: string[] }

const REGIONS: Record<string, Region[]> = {
  US: [...STATE_TARGETS.map((s) => ({ name: s.name, codes: [s.code] })), { name: 'DC', codes: ['DC'] }],
  CA: [
    { name: 'Alberta', codes: ['AB'] },
    { name: 'British Columbia', codes: ['BC'] },
    { name: 'Manitoba', codes: ['MB'] },
    { name: 'New Brunswick', codes: ['NB'] },
    { name: 'Newfoundland and Labrador', codes: ['NL'] },
    { name: 'Nova Scotia', codes: ['NS'] },
    { name: 'Ontario', codes: ['ON'] },
    { name: 'Prince Edward Island', codes: ['PE'] },
    { name: 'Quebec', codes: ['QC'] },
    { name: 'Saskatchewan', codes: ['SK'] },
  ],
  AU: [
    { name: 'New South Wales', codes: ['NSW'] },
    { name: 'Victoria', codes: ['VIC'] },
    { name: 'Queensland', codes: ['QLD'] },
    { name: 'Western Australia', codes: ['WA'] },
    { name: 'South Australia', codes: ['SA'] },
    { name: 'Tasmania', codes: ['TAS'] },
    { name: 'Australian Capital Territory', codes: ['ACT'] },
    { name: 'Northern Territory', codes: ['NT'] },
  ],
  GB: [{ name: 'England' }, { name: 'Scotland' }, { name: 'Wales' }, { name: 'Northern Ireland' }],
  DE: [
    'Baden-Württemberg',
    'Bayern',
    'Brandenburg',
    'Hessen',
    'Mecklenburg-Vorpommern',
    'Niedersachsen',
    'Nordrhein-Westfalen',
    'Rheinland-Pfalz',
    'Saarland',
    'Sachsen',
    'Sachsen-Anhalt',
    'Schleswig-Holstein',
    'Thüringen',
  ].map((name) => ({ name })),
}

const clean = (s: string) => s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim()

function findRegion(cc: string, text: string, byCode: boolean): string | null {
  const t = clean(text)
  if (!t) return null
  for (const r of REGIONS[cc] ?? []) {
    if (clean(r.name) === t || (byCode && r.codes?.some((c) => c.toLowerCase() === t))) return r.name
  }
  return null
}

// Region names that imply their country on their own. "Georgia" and "Victoria" are left out: they are also a country
// and a Canadian city. A name only counts when something comes before it ("Kleve, Nordrhein-Westfalen").
const AMBIGUOUS_REGIONS = new Set(['georgia', 'victoria'])
const REGION_IMPLIES_COUNTRY = new Map<string, string>()
for (const cc of ['US', 'CA', 'AU', 'DE']) {
  for (const r of REGIONS[cc]) {
    if (!AMBIGUOUS_REGIONS.has(clean(r.name))) REGION_IMPLIES_COUNTRY.set(clean(r.name), cc)
  }
}

const COUNTRY_BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(COUNTRY_NAMES).map(([code, name]) => [name.toLowerCase(), code]),
)

// Every UN member state by its plain name, so "Colombia, Remote" or "Athens, Attiki, Greece" is read (2026-11-25: our
// own list has 32 countries). Names the UN writes with a bracket ("Bahamas (The)") are left out, and so are Georgia (a
// US state), Jordan and Chad (also given names). Read only as the LAST part of the text: "Palau-solità i Plegamans,
// Catalonia" (a town in Spain) once read as Palau through the country-first rule below.
const UN_NAMES: Record<string, string> = Object.fromEntries(
  UN_MEMBER_STATES.filter(([, name]) => !name.includes('(') && !/^(?:georgia|jordan|chad)$/i.test(name)).map(([code, name]) => [
    name.toLowerCase(),
    code,
  ]),
)

const COUNTRY_ALIASES: Record<string, string> = {
  ...COUNTRY_BY_NAME,
  us: 'US',
  usa: 'US',
  'united states of america': 'US',
  uk: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  deutschland: 'DE',
  nederland: 'NL',
  österreich: 'AT',
  osterreich: 'AT',
  czechia: 'CZ',
  'royaume-uni': 'GB',
  // "Nottingham, ENG": UK addresses abbreviate England (read only as a whole part, never inside a word).
  eng: 'GB',
  // 2026-12-02 audit (missing_country): "Remote - Vietnam" (the UN writes "Viet Nam"), "Luxemburg, Luxemburg" (German),
  // "Calgary, AB, CAN" and "KOHO (CAN)". Each only as a whole part, so "Can be remote" is not Canada.
  vietnam: 'VN',
  luxemburg: 'LU',
  can: 'CA',
  // 2026-12-06 snapshot (missing_country): "UAE" (jobicy), and Saudi Arabia's usual short form.
  uae: 'AE',
  ksa: 'SA',
  // 2026-12-26 database audit (missing_country): Taiwan is not a UN member state, so no table above named it, and
  // "Taipei, Taiwan" paid in dollars fell through to the currency and was read as the US.
  taiwan: 'TW',
  // 2026-12-28 database audit (missing_country): the UN writes "Türkiye", so "Turkey" was in no table.
  turkey: 'TR',
}

// Words that sit next to a country in a remote job's text ("Remote - US", "Canada (Remote)", "Remote in the U.S.").
// "Florida remote work", "Remote/Home Colorado", "TN - Tennessee - Field", "Remote: West Coast US", "Midwest US" (2026-12-02
// audit): the work words, and a coast or the Midwest beside the country, which name no other place.
// "within": "London or remote within the UK" (missing_country, 2026-12-13). "anywhere": "Anywhere in the US- Remote" (2026-12-28). "office": "Singapore Office" (2027-01-01).
const FILLER = /\b(?:remote|virtual|hybrid|anywhere|office|in|within|the|only|based|work from home|wfh|work|home|field|(?:east|west) coast|midwest)\b/g

/**
 * Location text that says nothing about a place: hiring systems fill the field with instructions or placeholders
 * ("Defer to Job Opening Location", "See job description", "TBD", "N/A"). Shown as a location it reads as broken data,
 * so callers treat it as empty and fall back to the stored city or country.
 */
const PLACEHOLDER_LOCATION =
  /^(?:defer to (?:the )?job (?:opening|posting) location|see (?:the )?job (?:description|posting)|location:?\s*(?:tbd|tba)|tbd|tba|to be (?:determined|announced)|n\/?a|none|not specified|unspecified|-+)$/i

export function isPlaceholderLocation(text: unknown): boolean {
  const t = String(text ?? '').trim().replace(/[.\s]+$/, '')
  return t.length > 0 && PLACEHOLDER_LOCATION.test(t)
}

/**
 * The country a location text names, only when unambiguous: its last comma/dash-separated part is a country name or
 * alias ("Winnipeg, Canada", "Remote - US", "United States (Remote)"), or a state/province/Land that belongs to one
 * country ("Kleve, Nordrhein-Westfalen"). Two-letter codes such as CA or DE are never read as countries, and a text
 * that names two countries ("United States/Canada") gives null.
 */
export function countryFromText(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const code = countryFromTextOnce(text)
  // "Remote-United-States": a location written as one hyphenated word (Acquia's Greenhouse board; 2026-12-16 quality
  // snapshot, missing_country). Read again with spaces, only when the text has no space at all and the first read found
  // nothing, so a place with a hyphen in its name ("Winston-Salem", "Baden-Württemberg") reads as it did.
  if (code || /\s/.test(text) || !/\p{L}-\p{L}/u.test(text)) return code
  return countryFromTextOnce(text.replace(/-/g, ' '))
}

function countryFromTextOnce(text: string): string | null {
  // "Remote - US East": a direction right after the country is part of it (not "East Timor" or "West Virginia": only after us/usa).
  // A direction right before it too: "North East USA", "Remote (Central US)" (missing_country, 2026-12-10).
  const lower = text
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\b(usa?)\s+(?:(?:east|west)\s+coast|east|west|central|midwest)\b/g, '$1')
    .replace(/\b(?:(?:north|south)\s*(?:east|west)|central|midwest|east|west|(?:east|west)\s+coast)\s+(usa?)\b/g, '$1')
  // A Canadian postal code ("Waterloo, ON, CA, N2V 1C6") names Canada (missing_country, 2026-12-10).
  if (/\b[abceghjklmnprstvxy]\d[abceghj-nprstv-z] ?\d[abceghj-nprstv-z]\d\b/.test(lower) && /\b(?:ca|canada|ab|bc|mb|nb|nl|ns|nt|nu|on|pe|qc|sk|yt)\b/.test(lower)) return 'CA'
  // A colon separates too: "Remote - US: Select locations", "US: Washington Remote Worker" (2026-11-25).
  // " or " separates too: "London or remote within the UK" (2026-12-13).
  const split = (s: string) => s.split(/[,;|/:–—]|\s-\s|\sor\s/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const bracketed = lower.replace(/[()[\]]/g, ',')
  const parts = split(bracketed.replace(FILLER, ' '))
  const last = parts[parts.length - 1]
  if (!last) return null
  // "Remote - Texas": a word such as "remote" before the state counts as the something before it (see below).
  // "Remote California": the word alone counts too, with no comma or dash after it.
  const qualified = parts.length >= 2 || split(bracketed).length >= 2 || bracketed.replace(FILLER, ' ').trim() !== bracketed.trim()

  let code: string | null = COUNTRY_ALIASES[last] ?? UN_NAMES[last] ?? null
  if (!code) {
    // "ca united states": a state code run into the country name. Long names only, so "us" is never a suffix match.
    // "new mexico" ends in " mexico" but is a US state, not the country.
    for (const [name, c] of Object.entries(COUNTRY_BY_NAME)) {
      if (last.endsWith(` ${name}`) && last !== 'new mexico') code = c
    }
  }
  if (!code && qualified) code = REGION_IMPLIES_COUNTRY.get(last) ?? null
  if (!code) {
    // "France, Auvergne-Rhône-Alpes, Savoie (73)": the country comes first. Fine when exactly one country is named.
    const named = new Set(parts.map((p) => COUNTRY_ALIASES[p]).filter(Boolean))
    if (named.size === 1) code = Array.from(named)[0]
  }
  if (!code) return null

  const rest = lower.replace('northern ireland', '').replace(/\bnew mexico\b/g, '')
  for (const [name, c] of Object.entries(COUNTRY_BY_NAME)) {
    if (c !== code && new RegExp(`\\b${name}\\b`).test(rest)) return null
  }
  return code
}

// Words that name no single place: a remote job described only by these (or by several countries) has no country by
// rule (processLocation in lib/ingest/index.ts: remote jobs never take one from a city or the pay currency, nor from the
// source's stated country when the text names no single place), so the quality check does not count it as missing. Found 2026-11-25: 312 listed jobs at plain "Remote", 82 at "Remote / Worldwide", others at "EMEA".
const NO_SINGLE_PLACE = /\b(?:remote|job|jobs|worldwide|global|globally|anywhere|international|any location|location|work from home|wfh|distributed|emea|apac|apj|latam|namer|amer|americas|europe|european union|eu|asia|nordics|dach|benelux|middle east|africa|oceania|anz|north america|south america|in|the|and|or|only)\b/g

/** A remote job whose location names no single place: no country is right for it (pure). */
export function remoteWithoutSinglePlace(r: { remoteMode: string | null; locationRaw: string | null }): boolean {
  if (r.remoteMode !== 'remote') return false
  const text = (r.locationRaw ?? '').toLowerCase()
  if (countriesFromText(text).length >= 2) return true
  return text.replace(NO_SINGLE_PLACE, ' ').replace(/[^a-z]+/g, '') === ''
}
// Two-letter codes read as a country only when EVERY part of the text is a country ("US, CA, Remote"): the CA in
// "San Francisco, CA" is California. Left out: IN, IT, OR, ES, PL and the like, which are also words or states.
const CODE_AS_COUNTRY: Record<string, string> = {
  us: 'US', ca: 'CA', gb: 'GB', uk: 'GB', au: 'AU', nz: 'NZ', ie: 'IE', de: 'DE', fr: 'FR', nl: 'NL',
}
const LIST_FILLER = /\b(?:remote|virtual|hybrid|in|the|only|based|work from home|wfh|within|across|from)\b/g

/**
 * Every country a location text names, in order, without repeats: "Remote, Canada; Remote, United States", "United States &
 * Canada", "Remote (US/Canada)" and "US, CA, Remote" each give two. A state code beside a city is not a country, so
 * "San Francisco, CA, US" gives just the US. For remote jobs, where the text lists the countries the job is open to;
 * countryFromText stays the reader for one place (it gives null for two). Only the countries we have names for are found.
 */
export function countriesFromText(text: unknown): string[] {
  if (typeof text !== 'string') return []
  const parts = text
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[()[\]]/g, ',')
    .replace(LIST_FILLER, ' ')
    .split(/[,;|/–—&]|\s-\s|\b(?:or|and)\b/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const named = parts.map((p) => COUNTRY_ALIASES[p] ?? null)
  const everyPartIsACountry = parts.every((p, i) => named[i] || CODE_AS_COUNTRY[p])
  const codes = parts.map((p, i) => named[i] ?? (everyPartIsACountry ? CODE_AS_COUNTRY[p] : null))
  return Array.from(new Set(codes.filter((c): c is string => Boolean(c))))
}

export type JobLocationView = {
  /** Everything the reader sees in the chip, as plain text (also its tooltip). */
  text: string
  /** "First place +N more" for a `;` list, else null. */
  compact: string | null
  /** How many `;`-separated places the text names (1 for a single place), and the first of them. */
  count: number
  first: string
  /** For the flag. For a `;` list this is the first place's country. */
  countryCode: string | null
  remote: boolean
  /** Set for a single place only, so a page can link them. */
  city: string | null
  region: string | null
  countryName: string | null
}

type LocationFields = {
  remote?: boolean | null
  remoteMode?: string | null
  remoteRegion?: string | null
  city?: string | null
  stateCode?: string | null
  countryCode?: string | null
  locationRaw?: string | null
}

const MAX_TEXT = 90

/** "bay-area" -> "Bay Area" (slugs sometimes leak into locationRaw); long employer text is cut at a word. */
function tidy(value: string): string {
  let v = value.trim()
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(v)) {
    v = v
      .split('-')
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(' ')
  }
  if (v.length <= MAX_TEXT) return v
  const cut = v.slice(0, MAX_TEXT)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[,;:.\s-]+$/, '')}…`
}

const REMOTE_SCOPE: Record<string, string> = {
  'us-only': 'United States',
  canada: 'Canada',
  emea: 'EMEA',
  europe: 'Europe',
  apac: 'APAC',
  'uk-ireland': 'UK & Ireland',
}

/**
 * Where a remote job can be worked from. `remoteRegion` is "Global" on every live remote job, including 273 with a US
 * country code, so "Global" alone is not believed; the country code, then the text, decide.
 */
function remoteScope(job: LocationFields, cc: string | null, raw: string): string | null {
  const region = String(job.remoteRegion ?? '').trim().toLowerCase()
  if (REMOTE_SCOPE[region]) return REMOTE_SCOPE[region]
  if (cc) return countryName(cc)
  if (/\b(worldwide|anywhere|global)\b/i.test(raw)) return 'Worldwide'
  return null
}

export function describeJobLocation(job: LocationFields): JobLocationView {
  const raw = isPlaceholderLocation(job.locationRaw) ? '' : String(job.locationRaw ?? '').trim()
  const isRemote = job.remote === true || job.remoteMode === 'remote'
  const stored = normalizeCountryCode(job.countryCode)
  const city = job.city && !isPlaceholderLocation(job.city) ? tidy(String(job.city)) : null
  const none = { compact: null, count: 1, first: '', city: null, region: null, countryName: null }

  const places = Array.from(new Set(raw.split(';').map((p) => p.trim()).filter(Boolean)))

  if (isRemote) {
    const cc = stored ?? countryFromText(places[0] ?? raw)
    const scope = remoteScope(job, cc, raw)
    return { ...none, text: scope ? `Remote · ${scope}` : 'Remote', countryCode: cc, remote: true }
  }

  // "Los Angeles; Miami; New York City": several workplaces. The stored city/country (if any) describe one of them.
  if (places.length >= 2) {
    const first = tidy(places[0])
    return {
      ...none,
      text: places.map(tidy).join('; '),
      compact: `${first} +${places.length - 1} more`,
      count: places.length,
      first,
      countryCode: stored ?? countryFromText(places[0]),
      remote: false,
    }
  }

  // City + country, unless the text says the country is a different one (stored data and text can disagree; then the
  // text is what the reader sees, so its country is the one flagged).
  const textCountry = countryFromText(raw)
  const cc = textCountry ?? stored
  if (city && stored && !(textCountry && textCountry !== stored)) {
    const segments = raw.split(',').map((s) => s.trim())
    const fromCode = job.stateCode ? findRegion(stored, String(job.stateCode), true) : null
    const fromText =
      segments
        .slice(1)
        .filter((s) => clean(s) !== clean(city))
        .map((s) => findRegion(stored, s, true))
        .find(Boolean) ?? null
    const region = fromCode ?? fromText
    const name = countryName(stored)
    return {
      text: [city, region, name].filter(Boolean).join(', '),
      compact: null,
      count: 1,
      first: city,
      countryCode: stored,
      remote: false,
      city,
      region,
      countryName: name,
    }
  }

  if (raw) {
    const segments = raw.split(',')
    const name = cc ? countryName(cc) : null
    // A country on its own ("Deutschland", "Virtual - Canada") is replaced by the country's name; a place whose country
    // was only worked out from a state ("Kleve, Nordrhein-Westfalen") gets the name added.
    const text =
      name && segments.length === 1 && textCountry === cc
        ? name
        : name && !COUNTRY_ALIASES[clean(segments[segments.length - 1])]
          ? `${tidy(raw)}, ${name}`
          : tidy(raw)
    return { ...none, text, countryCode: cc, remote: false }
  }
  if (stored) return { ...none, text: countryName(stored) as string, countryCode: stored, remote: false }
  return { ...none, text: 'Location not specified', countryCode: null, remote: false }
}

const fold = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

// Cities with no page of their own whose jobs, on site or hybrid and paid in euros (which names no country), had no
// country: missing_country at the 2026-12-09 database audit (Aachen 2, Eindhoven Area 2, Amersfoort 2, Antwerp,
// Düsseldorf, Alicante, Pasching). They place a job only, and add no page.
const MORE_CITIES: ReadonlyArray<readonly [string, string]> = [
  ['aachen', 'DE'],
  ['dusseldorf', 'DE'],
  ['eindhoven', 'NL'],
  ['amersfoort', 'NL'],
  ['antwerp', 'BE'],
  ['alicante', 'ES'],
  ['pasching', 'AT'],
  // missing_country at the 2026-12-28 database audit (Köln, Dortmund (DE), Salzburg, Limassol, Brussels).
  ['koln', 'DE'],
  ['cologne', 'DE'],
  ['dortmund', 'DE'],
  ['salzburg', 'AT'],
  ['limassol', 'CY'],
  ['brussels', 'BE'],
  ['bruxelles', 'BE'],
  // US places that remote jobs paid in dollars name (missing_country, 2026-12-10; lib/ingest/index.ts namesOnlyCitiesIn).
  ['palo-alto', 'US'],
  ['new-york-city', 'US'],
  ['nyc', 'US'],
  ['oakland', 'US'],
  ['san-francisco-bay-area', 'US'],
  ['sf-bay-area', 'US'],
  ['bay-area', 'US'],
  ['washington-d-c', 'US'],
  ['santa-clara', 'US'],
  ['fort-myers', 'US'],
  // A Canadian city remote jobs paid in Canadian dollars name (missing_country, 2026-12-10).
  ['mississauga', 'CA'],
]

const CITY_COUNTRY = new Map([
  ...MORE_CITIES,
  ...CITY_TARGETS.flatMap((c) =>
    c.countryCode ? [[c.slug, c.countryCode] as const, [fold(c.label), c.countryCode] as const] : [],
  ),
])

/** The country of a city we have a page for ("Amsterdam" -> NL, "Zürich" -> CH) or of MORE_CITIES, else null. Ambiguous names (London, ON) are the caller's risk. */
export function countryFromCity(city: unknown): string | null {
  return typeof city === 'string' ? (CITY_COUNTRY.get(fold(city)) ?? null) : null
}
