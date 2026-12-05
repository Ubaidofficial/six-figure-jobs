// lib/seo/indexingPhase.ts
//
// Phased indexing rollout for a low-authority site.
//
// Context: only the homepage was indexed despite Google crawling ~20k URLs.
// The unindexed pages weren't broken — Google's algorithm just doesn't trust
// the site to absorb that many URLs yet. Adding more crawlable pages makes
// the "Crawled - currently not indexed" bucket worse, not better.
//
// Strategy: ship URLs to Google in tiers. Phase 1 = ~50 hand-picked pages.
// Once GSC confirms most are indexed, bump INDEXING_PHASE to 2 and unlock
// the next tier. Every sitemap + page metadata consults this module to
// decide what's discoverable.
//
// Env var: `INDEXING_PHASE` (default 1). Set to 2 or 3 to expand.

import { isSalaryLocationReleased, isSalaryLocationRole } from './salaryLocationBatches'

export type IndexingPhase = 1 | 2 | 3

function readPhaseFromEnv(): IndexingPhase {
  const raw = process.env.INDEXING_PHASE
  if (!raw) return 1
  const n = Number(raw)
  if (n === 2) return 2
  if (n === 3) return 3
  return 1
}

let cachedPhase: IndexingPhase | null = null

export function getIndexingPhase(): IndexingPhase {
  if (cachedPhase != null) return cachedPhase
  cachedPhase = readPhaseFromEnv()
  return cachedPhase
}

// Resets the cache. Tests only — production reads from env once per boot.
export function __resetIndexingPhaseCacheForTests(): void {
  cachedPhase = null
}

export function isPhase1(): boolean {
  return getIndexingPhase() === 1
}

export function isPhase2OrLater(): boolean {
  return getIndexingPhase() >= 2
}

export function isPhase3OrLater(): boolean {
  return getIndexingPhase() >= 3
}

// ─── Phase 1 allowlists ──────────────────────────────────────────────────────
//
// Hand-curated for the foundation phase. Quality over quantity — these are the
// pages with the most unique content, internal links, and highest job counts.

// Top tech role slugs that have the most jobs + best-quality salary data.
// Aligns with the lib/roles canonical slug set.
export const PHASE_1_ROLE_SLUGS = new Set<string>([
  'software-engineer',
  'backend-engineer',
  'frontend-engineer',
  'full-stack-engineer',
  'data-engineer',
  'data-scientist',
  'machine-learning-engineer',
  'devops-engineer',
  'product-manager',
  'engineering-manager',
])

// Top country codes (ISO-2) where we have meaningful job volume.
export const PHASE_1_COUNTRY_CODES = new Set<string>(['US', 'GB', 'CA', 'DE', 'AU'])

// Salary pages by country and city (/salary/<role>/<country>[/<city>]) for every canonical role are released in batches
// by country (lib/seo/salaryLocationBatches.ts; Spain first, owner's decision 2026-12-05). Each page still needs
// MIN_SALARY_ROLE_LOCATION_INDEXABLE_JOBS listings, and each batch's sitemap lists exactly those pages.

// Pillar hub paths that should always be indexable, regardless of phase.
// These are the entry points that funnel crawl budget into the rest of the site.
export const ALWAYS_INDEXABLE_HUBS = new Set<string>([
  '/',
  '/jobs',
  '/companies',
  '/salary',
  '/remote',
  // Directory of remote six-figure employers (2026-11-09); one page, its companies are already indexable.
  '/remote/companies',
  // Roles ranked by median pay and the no-degree list (2026-11-09), for "high paying jobs" and "six figure jobs
  // without a degree"; each built from live listings.
  '/high-paying-jobs',
  // The monthly Six-Figure Job Pay Report (2026-11-15): one permanent research URL, refreshed monthly, built to earn links.
  '/high-paying-jobs-report',
  // Its versioned method and data dictionary (2026-11-15), the page that makes the report's numbers checkable.
  '/high-paying-jobs-report/method',
  // What is being hired for right now, from the listings (2026-11-22); noindex itself below 50 open jobs.
  '/trends',
  '/jobs/no-degree',
  // Four-day-week jobs paying $100k+ (2026-11-09), for "4 day work week jobs"; indexable only with enough jobs.
  '/jobs/4-day-week',
])

// Sitemap families that ship URLs in Phase 1. Families NOT in this set should
// return an empty <urlset> (still 200 OK so Google doesn't error, but no URLs
// to crawl).
//
// Why this list:
//   - Hubs are the four pillar URLs (handled inline, no family).
//   - sitemap-jobs is NOT listed (2026-11-11): Phase 1 asks Google to index the
//     ~100 hub pages first. The jobs sitemap had 5,000 URLs (50 times the hubs)
//     while Google indexed only the homepage and left the hubs "Crawled -
//     currently not indexed". Job pages stay indexable and linked from the hubs
//     (Google can still find them), but are not submitted until phase 2.
//   - sitemap-salary ships salary-tier hubs (/jobs/100k-plus etc.), which are
//     already gated at 5 jobs.
//   - sitemap-company ships only the manifest-unlocked companies (already
//     drip-released by the companyPublishing manifest).
//
// Everything else (city, country, level, skills, remote, browse, category,
// blog, slices, etc.) is silenced in Phase 1.
export const PHASE_1_ENABLED_SITEMAP_FAMILIES = new Set<string>([
  'sitemap-company',
  'sitemap-salary',
  // Only the phase-1 countries are listed in phase 1 (see lib/seo/countrySitemap.ts).
  'sitemap-country',
])

/**
 * Returns true if a sitemap family should ship URLs in the current phase.
 * Use inside each `app/sitemap-<family>.xml/route.ts` GET handler to early-
 * return an empty urlset when the family is silenced.
 */
export function isSitemapFamilyEnabled(family: string): boolean {
  if (isPhase2OrLater()) return true
  return PHASE_1_ENABLED_SITEMAP_FAMILIES.has(family)
}

/**
 * 200 OK empty <urlset> with a meta comment explaining the silencing. We
 * return 200 (not 404) so Google's sitemap fetcher doesn't flag the family as
 * broken — just sees zero URLs to crawl. Each route calls this when its family
 * is silenced by the current phase.
 */
export function buildPhase1SilencedSitemapResponse(family: string): Response {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <!-- ${family} silenced by INDEXING_PHASE=${getIndexingPhase()} — bump to 2 to re-enable -->
</urlset>`
  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600',
      'X-Indexing-Phase': String(getIndexingPhase()),
      'X-Indexing-Phase-Silenced': '1',
    },
  })
}

export type IndexabilityContext = {
  roleSlug?: string | null
  countryCode?: string | null
  /** The city of a /salary/<role>/<country>/<city> page (its city pages are released apart from its country pages). */
  citySlug?: string | null
  pathname?: string | null
  /**
   * 'country' for /jobs/location/<country> listing pages; 'salary-location' for /salary/<role>/<country>[/<city>];
   * 'salary-city' for the city hubs /salary/city/<city>; 'salary-country' for the country hubs /salary/country/<country>.
   */
  pageType?: 'country' | 'salary-location' | 'salary-city' | 'salary-country'
}

/**
 * Phase-aware indexability override. Page-level `generateMetadata` should call
 * this last, after its own family-specific gate (e.g. min-job-count) has
 * passed. If it returns false, set robots: { index: false, follow: true }.
 *
 * The intent is "I'd otherwise be indexable, BUT the rollout phase hasn't
 * unlocked my page type yet." In Phase 2+ this always returns true.
 */
export function isPhaseIndexable(ctx: IndexabilityContext): boolean {
  if (isPhase2OrLater()) return true

  const pathname = String(ctx.pathname || '').trim()
  if (pathname && ALWAYS_INDEXABLE_HUBS.has(pathname)) return true

  const roleSlug = String(ctx.roleSlug || '').toLowerCase().trim()
  const countryCode = String(ctx.countryCode || '').toUpperCase().trim()

  // Country listing pages for the five phase-1 countries (the biggest pages on the site, with the most jobs).
  if (ctx.pageType === 'country' && countryCode && PHASE_1_COUNTRY_CODES.has(countryCode)) {
    return true
  }

  // Salary pages for any role in a country (or its cities) whose batch is released.
  if (
    ctx.pageType === 'salary-location' &&
    roleSlug &&
    isSalaryLocationRole(roleSlug) &&
    countryCode &&
    isSalaryLocationReleased(countryCode, ctx.citySlug ?? null)
  ) {
    return true
  }

  // City salary hubs, released with their country's city pages.
  if (ctx.pageType === 'salary-city' && countryCode && ctx.citySlug && isSalaryLocationReleased(countryCode, ctx.citySlug)) {
    return true
  }

  // Country salary hubs, released with their country's country pages.
  if (ctx.pageType === 'salary-country' && countryCode && isSalaryLocationReleased(countryCode, null)) {
    return true
  }

  // Salary guides for top roles (no country = the broad guide)
  if (roleSlug && PHASE_1_ROLE_SLUGS.has(roleSlug) && !countryCode) {
    return true
  }

  // Role × country only if BOTH are in the allowlist
  if (
    roleSlug &&
    PHASE_1_ROLE_SLUGS.has(roleSlug) &&
    countryCode &&
    PHASE_1_COUNTRY_CODES.has(countryCode)
  ) {
    return true
  }

  return false
}
