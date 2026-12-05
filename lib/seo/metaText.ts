// lib/seo/metaText.ts
//
// Pure helpers for <title> and meta description text. No Prisma, no Next imports, so they unit-test cleanly.
//
// Google truncates by pixel width, not characters (roughly 580-600px for titles, ~920px for descriptions on
// desktop), so these limits are conventions that keep the part that earns the click inside the visible text.
import { SITE_NAME } from './site'

/**
 * Hard limit for any <title>. Search results show roughly the first 60 characters, and site audits (OpenSEO)
 * flag anything longer, so 60 is the cap: templates drop the brand suffix first, then optional words.
 */
export const TITLE_MAX = 60
/** Descriptions aim for 130-155 characters. */
export const DESCRIPTION_MIN = 130
export const DESCRIPTION_MAX = 155

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Nov 2026", in UTC. */
export function monthYear(now: Date = new Date()): string {
  return `${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()}`
}

/**
 * Closing line of a listing description: freshness with the month and year, then what the page counts, last
 * ("Updated daily on Six Figure Jobs (Nov 2026): 897 open roles."). Only for pages whose listings the daily ingest
 * refreshes. `detail` ends in its own full stop.
 */
export function updatedLine(detail?: string): string {
  const base = `Updated daily on ${SITE_NAME} (${monthYear()})`
  return detail ? `${base}: ${detail}` : `${base}.`
}

/** Cut `text` to at most `max` characters at a word boundary and add an ellipsis. A single over-long word is hard-cut. */
export function truncateAtWord(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const room = clean.slice(0, max - 1)
  const lastSpace = room.lastIndexOf(' ')
  const cut = lastSpace > 0 ? room.slice(0, lastSpace) : room
  return `${cut.replace(/[\s,;:|–—-]+$/, '')}…`
}

/** Characters as a search result shows them: a flag emoji is two code points, not four UTF-16 units. */
const visibleLength = (s: string) => [...s].length

/** First candidate that fits, else the last (shortest) candidate cut at a word boundary. */
export function fitTitle(candidates: string[], max: number = TITLE_MAX): string {
  const fits = candidates.find((c) => visibleLength(c) <= max)
  if (fits) return fits
  return truncateAtWord(candidates[candidates.length - 1], max)
}

/** Flag emoji for an ISO 3166-1 alpha-2 country code ("GB" is 🇬🇧); "" when the code is not two letters. */
export function countryFlag(code: string | null | undefined): string {
  const raw = String(code ?? '').trim().toUpperCase()
  const c = raw === 'UK' ? 'GB' : raw
  if (!/^[A-Z]{2}$/.test(c)) return ''
  return String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65))
}

/**
 * The bracketed month and year that close a listing title ("[Nov 2026]"): a freshness cue for the reader, true because
 * the listings are refreshed daily. It is not a keyword (US searches for "software engineer salary 2026" are about 20
 * a month, OpenSEO 2026-11-14), so it is the first thing to change if Search Console shows it does not lift clicks. It
 * is not "Today": Google recrawls a page every few days or weeks, so a day-level label would show out of date. The one
 * place to change it.
 */
export function titleDateTag(now: Date = new Date()): string {
  return `[${monthYear(now)}]`
}

/** A place name with its flag emoji before it ("🇬🇧 London"); the bare name when the country code is not known. */
export function flagged(placeLabel: string, countryCode: string | null | undefined): string {
  const flag = countryFlag(countryCode)
  return flag ? `${flag} ${placeLabel}` : placeLabel
}

/**
 * Topic-first title that ends with the date tag and the brand ("Python Jobs Paying $100k+ [Nov 2026] | Six Figure
 * Jobs"). A flag belongs next to the place it marks, inside the topic (`flagged()`). A qualifier that starts with ":"
 * attaches without a space. When it is too long the brand drops first, then the qualifier ("Paying $100k+"), then the
 * date tag.
 */
export function buildListingTitle(parts: { topic: string; qualifier?: string; brand?: string }): string {
  const brand = parts.brand ?? SITE_NAME
  const tag = ` ${titleDateTag()}`
  const joiner = parts.qualifier?.startsWith(':') ? '' : ' '
  const full = `${parts.topic}${parts.qualifier ? `${joiner}${parts.qualifier}` : ''}`
  const short = parts.topic
  return fitTitle([`${full}${tag} | ${brand}`, `${full}${tag}`, `${short}${tag} | ${brand}`, `${short}${tag}`, `${short} | ${brand}`, short])
}

/**
 * Description built as: lead (the live count and subject) + optional slots + a closing phrase.
 * Each slot is a list of alternatives, longest first; slots are filled in order with the longest alternative that
 * still leaves the whole text within `max`. A slot with no fitting alternative is skipped. If the required parts
 * alone are too long, the text is cut at a word boundary.
 */
export function buildDescription(
  lead: string,
  slots: Array<Array<string | null | undefined>>,
  closing: string = updatedLine(),
  max: number = DESCRIPTION_MAX,
): string {
  const chosen: string[] = []
  const join = (extra: string[]) => [lead, ...extra, closing].filter(Boolean).join(' ')
  for (const slot of slots) {
    const options = slot.filter((s): s is string => Boolean(s))
    const fit = options.find((o) => join([...chosen, o]).length <= max)
    if (fit) chosen.push(fit)
  }
  const text = join(chosen)
  return text.length <= max ? text : truncateAtWord(text, max)
}

/** A sentence about pay that is true for every page we use it on: salary is shown on each listing. */
export const SALARY_SHOWN: string[] = [
  'Salary shown upfront on every listing, with direct links to apply on the employer’s own page.',
  'Salary shown upfront on every listing, with direct links to apply.',
  'Salary shown upfront, with direct links to apply.',
  'Salary shown upfront, direct apply links.',
  'Salary shown upfront.',
]

/** `updatedLine` with the live job count last, or the bare freshness line when there is none. */
export function freshnessClosing(count?: number | null): string {
  return count && count > 0 ? updatedLine(`${count.toLocaleString()} open roles.`) : updatedLine()
}

/**
 * Description for a listing page: `lead` says what the page lists ("$100k+ jobs in Austin."), `extras` are optional
 * filler sentences (each a list of alternatives, longest first) used only if they fit, and the live `count` closes it.
 */
export function buildListingDescription(
  lead: string,
  extras: Array<Array<string | null | undefined>> = [],
  count?: number | null,
): string {
  return buildDescription(lead, [...extras, SALARY_SHOWN], freshnessClosing(count))
}

/** Home page description: live job and company counts, the benefit, freshness. */
export function buildHomeDescription(totalJobs: number, totalCompanies: number): string {
  return buildDescription(
    // "6-figure" and "high-paying" are how many people search for these jobs ("6 figure jobs", "high paying jobs");
    // the title and H1 already say "Six Figure Jobs" / "Six-figure jobs" (2026-11-09). The counts come last.
    'High-paying 6-figure jobs ($100k+) at top companies.',
    [
      [
        'Salary shown upfront, no entry-level noise. Remote and on-site roles.',
        'Salary shown upfront, no entry-level noise.',
        'Salary shown upfront.',
      ],
    ],
    updatedLine(`${totalJobs.toLocaleString()}+ jobs at ${totalCompanies.toLocaleString()}+ companies.`),
  )
}

/**
 * Count-first title test (owner's request, 2026-12-05, after remjobs.works reported that the pages ChatGPT cites lead
 * with the number of open jobs): these role hubs lead their title with the live count ("194 Machine Learning Engineer
 * Jobs Paying $100k+ [Dec 2026]"); COUNT_FIRST_TITLE_CONTROL_ROLES, chosen with similar Search Console impressions,
 * keep the usual title. Judged in SEOConsole (Google clicks and AI-assistant sessions) and with the AI crawler counts
 * (`database audit`); remove or widen once it has a result.
 */
export const COUNT_FIRST_TITLE_ROLES = new Set([
  'senior-frontend-engineer',
  'machine-learning-engineer',
  'backend-engineer',
  'full-stack-engineer',
  'software-engineer',
])
export const COUNT_FIRST_TITLE_CONTROL_ROLES = [
  'senior-software-engineer',
  'devops-engineer',
  'data-engineer',
  'frontend-engineer',
  'data-scientist',
] as const
/** Below this many open jobs the title keeps its usual form ("3 … Jobs" reads as an empty page). */
export const COUNT_FIRST_TITLE_MIN_JOBS = 10

/** Role hub title (/jobs/[role]): "Software Engineer Jobs Paying $100k+ [Dec 2026]", count first for the test group. */
export function buildRoleTitle(roleSlug: string, roleTitle: string, total: number): string {
  const countFirst = COUNT_FIRST_TITLE_ROLES.has(roleSlug) && total >= COUNT_FIRST_TITLE_MIN_JOBS
  const topic = countFirst ? `${total.toLocaleString('en-US')} ${roleTitle} Jobs` : `${roleTitle} Jobs`
  return buildListingTitle({ topic, qualifier: 'Paying $100k+' })
}

/** Role listing description (/jobs/[role]). `avgUsd` is the average of the page's own USD salary data. */
export function buildRoleDescription(roleTitle: string, total: number, avgUsd: number | null): string {
  if (total <= 0) {
    return buildDescription(`Browse ${roleTitle} jobs paying $100k+.`, [SALARY_SHOWN])
  }
  const avg = avgUsd ? Math.round(avgUsd / 1000) : null
  return buildDescription(
    `High-paying ${roleTitle} jobs ($100k+)${avg ? `, ~$${avg}k average salary` : ''}.`,
    [SALARY_SHOWN],
    freshnessClosing(total),
  )
}

/**
 * Company page title. Leads with "<Company> Jobs", the way people search for an employer's openings ("openai jobs");
 * long names fall back, never overflow.
 */
export function buildCompanyPageTitle(name: string): string {
  const tag = titleDateTag()
  return fitTitle([
    `${name} Jobs Paying $100k+ ${tag} | ${SITE_NAME}`,
    `${name} Jobs Paying $100k+ ${tag}`,
    `${name} Jobs ${tag} | ${SITE_NAME}`,
    `${name} Jobs ${tag}`,
    `${name} Jobs`,
  ])
}

/** Company page description from values the page already computes: count, top hiring areas, highest pay. */
export function buildCompanyPageDescription(
  name: string,
  jobCount: number,
  topRoles: string[],
  highestSalaryLabel: string | null,
): string {
  const roles = topRoles.slice(0, 3)
  const rolesText = roles.length ? `Top roles: ${roles.join(', ')}.` : null
  const rolesShort = roles.length ? `Roles: ${roles.slice(0, 2).join(', ')}.` : null
  const pay = highestSalaryLabel ? `Highest listed pay ${highestSalaryLabel}.` : null
  return buildDescription(
    `${name} jobs paying $100k+.`,
    [[pay], [rolesText, rolesShort], ['Salary shown upfront, with direct links to apply.', 'Salary shown upfront.']],
    freshnessClosing(jobCount),
  )
}

/**
 * /companies title. The directory lists only companies with `minJobs`+ open jobs, a subset of every company hiring
 * (the number the home page quotes), so the title says which companies it counts.
 */
export function buildCompaniesIndexTitle(): string {
  return buildListingTitle({ topic: 'Top Companies Hiring $100k+ Jobs' })
}

/**
 * /companies description (meta only; the CollectionPage JSON-LD keeps its own text). The directory is the companies
 * with `minJobs`+ open jobs; `totalCompaniesHiring` (every company with an open job, as on the home page) is quoted
 * beside it so the two numbers never read as a contradiction.
 */
export function buildCompaniesIndexDescription(
  totalCompanies: number,
  totalEligibleJobs: number,
  totalCompaniesHiring: number,
  minJobs: number,
): string {
  if (totalCompanies <= 0) {
    return buildDescription('Companies hiring for $100k+ tech jobs.', [
      ['Six-figure roles at top startups and high-growth companies, salary shown upfront.'],
    ])
  }
  const of = totalCompaniesHiring > totalCompanies ? ` of ${totalCompaniesHiring.toLocaleString()}` : ''
  return buildDescription(
    `Top companies hiring $100k+ jobs, with ${minJobs}+ open roles each.`,
    [
      [
        'Six-figure roles at top startups and high-growth companies, salary shown upfront.',
        'Six-figure roles at top startups, salary shown upfront.',
        'Salary shown upfront.',
      ],
    ],
    updatedLine(`${totalCompanies.toLocaleString()}${of} companies, ${totalEligibleJobs.toLocaleString()} jobs.`),
  )
}

/**
 * /jobs hub title: "six-figure jobs" and "high-paying jobs" are the two ways people search for what this page lists
 * (keyword research, 2026-11-11). Not "tech": the hub also lists sales, finance, legal and operations roles.
 * `pageSuffix` is " (Page 2)" style text for deeper pages.
 */
export function buildJobsHubTitle(pageSuffix = ''): string {
  return buildListingTitle({
    topic: 'Jobs Paying $100k+',
    qualifier: `: Browse by Role & Country${pageSuffix}`,
  })
}

/** /jobs hub description with the live count. Pass the same total the page shows, so the two never disagree. */
export function buildJobsHubDescription(total: number | null): string {
  return buildListingDescription(
    'High-paying six-figure jobs paying $100k+, open now.',
    [['Filter by role, country or seniority.']],
    total,
  )
}

/**
 * Salary-tier page title ("5,753 Jobs That Pay $100k–$199k a Year | Six Figure Jobs"), worded the way people search
 * for these jobs ("jobs that pay 100k a year", "jobs that pay 200k").
 */
export function buildSalaryTierTitle(rangeLabel: string): string {
  return buildListingTitle({ topic: `Jobs That Pay ${rangeLabel} a Year` })
}

/** Salary-tier page description with the live count. */
export function buildSalaryTierDescription(rangeLabel: string, total: number): string {
  if (total <= 0) return buildDescription(`Browse jobs that pay ${rangeLabel} a year.`, [SALARY_SHOWN])
  return buildListingDescription(
    `Jobs that pay ${rangeLabel} a year, open now.`,
    [['Filter by role, country, remote work or seniority.', 'Filter by role or country.']],
    total,
  )
}

/** City page title ("High-Paying Jobs in 🇺🇸 Austin ($100k+) [Nov 2026]"); fits TITLE_MAX for any city. */
export function buildCityTitle(cityLabel: string, salaryLabel: string, countryCode?: string | null): string {
  return buildListingTitle({
    topic: `High-Paying Jobs in ${flagged(cityLabel, countryCode)}`,
    qualifier: `(${salaryLabel})`,
  })
}

/** Countries whose name takes "the" in running text ("jobs in the United States", not "jobs in United States"). */
const COUNTRIES_WITH_THE = new Set(['United States', 'United Kingdom', 'Netherlands', 'United Arab Emirates', 'Philippines'])

/** How people search for these two ("high paying jobs in us" is about 8.1k US searches a month, OpenSEO 2026-11-14). */
const COUNTRY_SHORT: Record<string, string> = { 'United States': 'US', 'United Kingdom': 'UK' }

/**
 * "the US" / "the UK" for the two countries searched by their short name, "the Netherlands" for the others that take
 * "the", else the label as is. For "jobs in ${...}" phrases; with a country code the flag goes right before the name
 * ("the 🇺🇸 US", "🇨🇦 Canada"). `short: false` keeps the full name ("the United States") for body text.
 */
export function inCountry(countryLabel: string, countryCode?: string | null, short = true): string {
  const label = short ? (COUNTRY_SHORT[countryLabel] ?? countryLabel) : countryLabel
  const name = flagged(label, countryCode)
  return COUNTRIES_WITH_THE.has(countryLabel) ? `the ${name}` : name
}

/** Country page title ("High-Paying Jobs in 🇨🇦 Canada (C$120k+) [Nov 2026]"). */
export function buildCountryTitle(countryLabel: string, salaryLabel: string, countryCode?: string | null): string {
  return buildListingTitle({
    topic: `High-Paying Jobs in ${inCountry(countryLabel, countryCode)}`,
    qualifier: `(${salaryLabel})`,
  })
}

/** Skill page title ("674 Python Jobs Paying $100k+ | Six Figure Jobs"), the same shape as role pages. */
export function buildSkillTitle(skillLabel: string): string {
  return buildListingTitle({ topic: `${skillLabel} Jobs`, qualifier: 'Paying $100k+' })
}

/**
 * Role salary guide title. Leads with "<Role> Salary", the way people search ("software engineer salary"), and the
 * median when the page has one ("Software Engineer Salary: $229k Median | Six Figure Jobs").
 */
export function buildSalaryGuideTitle(roleName: string, bandLabel: string, medianUsd: number | null): string {
  const median = medianUsd ? `$${Math.round(medianUsd / 1000)}k Median` : null
  const tag = titleDateTag()
  return fitTitle([
    ...(median
      ? [`${roleName} Salary: ${median} ${tag} | ${SITE_NAME}`, `${roleName} Salary: ${median} ${tag}`, `${roleName} Salary: ${median}`]
      : []),
    `${roleName} Salary Guide (${bandLabel}) ${tag} | ${SITE_NAME}`,
    `${roleName} Salary Guide (${bandLabel}) ${tag}`,
    `${roleName} Salary Guide (${bandLabel})`,
    `${roleName} Salary`,
  ])
}

/** Category page title ("1,420 Engineering Jobs Paying $100k+ | Six Figure Jobs"), the same shape as role pages. */
export function buildCategoryTitle(categoryLabel: string): string {
  return buildListingTitle({ topic: `${categoryLabel} Jobs`, qualifier: 'Paying $100k+' })
}
