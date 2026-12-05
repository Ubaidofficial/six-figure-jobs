import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { checkJobAvailability } from './lib/jobs/jobAvailabilityCheck'
import { guardJobPage } from './lib/security/scrapeGuard'
import { canonicalHostFor, getSiteUrl } from './lib/seo/site'
import { sessionAccount, verifySessionToken } from './lib/admin/session'
import { recordAiCrawlerHit } from './lib/analytics/aiCrawlerHits'

// Next.js 16 `proxy.ts` always runs in the Node.js runtime (no `runtime`
// override allowed — that errors at build time). Node access is what lets us
// call Prisma directly for the /job/:slug 410 check below; under the old
// edge-only middleware setup we couldn't tell Google the difference between a
// removed job (410) and an unknown URL (404), which caused the "Not found
// (404)" pile-up in Google Search Console.
// `.xml` (sitemaps, RSS) goes through the proxy so the old domain's sitemaps 301 to the new host like its pages; other
// static files (images, `.txt` key files, `.json`) do not, except /llms.txt, so that AI crawlers' reads of it are counted
// (lib/analytics/aiCrawlerHits.ts). robots.txt stays out: through the proxy, the old domain's robots.txt would 301 too.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|json)).*)',
    '/llms.txt',
  ],
}

const ADMIN_ROOT = '/ubaid93'
const PUBLIC_PATHS = [`${ADMIN_ROOT}/login`, `${ADMIN_ROOT}/setup`]

// `seniority` and `tech` were here too, but the filter panel on role pages writes them, so the 308 silently undid those
// filters (2026-11-11). Filtered views are noindex, so they need no redirect.
const LEGACY_ROLE_QUERY_KEYS = ['skill'] as const

function normalizeLegacyRoleQuery(request: NextRequest): NextResponse | null {
  const url = request.nextUrl.clone()
  if (!url.pathname.startsWith('/jobs/')) return null

  const segments = url.pathname.split('/').filter(Boolean)
  // Only normalize legacy query params on /jobs/:role routes.
  if (segments.length !== 2) return null

  let changed = false
  for (const key of LEGACY_ROLE_QUERY_KEYS) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key)
      changed = true
    }
  }

  if (!changed) return null
  return NextResponse.redirect(url, { status: 308 })
}

// Every parameter the listing filters write must be here: an unknown one is removed with a 301. `role`, `seniority` and
// `companySize` were missing, so those filters always fell back to the unfiltered page (2026-11-11).
const ALLOWED_PUBLIC_QUERY_PARAMS = new Set([
  'page',
  'q',
  'role',
  'seniority',
  'companySize',
  'tech',
  'visa',
  'equity',
  'hideRecruiters',
  'hideClearance',
  'exact',
  'country',
  'remoteMode',
  'sort',
  'view',
  'minSalary',
  'maxSalary',
  'remoteRegion',
  'level',
  'skill',
  'industry',
  'company',
  'state',
  'city',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'gclid',
  'fbclid',
  'msclkid',
])

function enforceQueryAllowlist(request: NextRequest): NextResponse | null {
  const url = request.nextUrl.clone()
  
  if (request.method !== 'GET') return null
  if (!url.pathname.startsWith('/jobs')) return null

  let changed = false
  const keysToDelete: string[] = []

  url.searchParams.forEach((_, key) => {
    if (!ALLOWED_PUBLIC_QUERY_PARAMS.has(key)) {
      keysToDelete.push(key)
    }
  })

  if (keysToDelete.length > 0) {
    keysToDelete.forEach((key) => url.searchParams.delete(key))
    return NextResponse.redirect(url, { status: 301 })
  }

  return null
}

function buildGoneResponse(): NextResponse {
  // Minimal 410 body — Google reads the status, not the HTML. Keeping the body
  // small avoids wasting bandwidth and prevents accidental indexing.
  return new NextResponse(
    '<!doctype html><title>Gone</title>This job posting is no longer available.',
    {
      status: 410,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=86400, stale-while-revalidate=86400',
        'X-Robots-Tag': 'noindex',
      },
    },
  )
}

async function handleJobDetailStatus(request: NextRequest): Promise<NextResponse | null> {
  const match = request.nextUrl.pathname.match(/^\/job\/([^/]+)\/?$/)
  if (!match) return null

  try {
    const availability = await checkJobAvailability(match[1])
    if (availability === 'expired' || availability === 'stale') {
      return buildGoneResponse()
    }
  } catch (err) {
    // Don't break the request if the lookup fails — the page route will fall
    // back to its own DB query and 404 path. We just lose the 410 upgrade.
    console.error('[proxy] job availability check failed', err)
  }
  return null
}

export async function proxy(request: NextRequest) {
  // A path whose percent-encoding is not valid UTF-8 (e.g. "/company/%E2%82", half a character) made the production
  // server answer 500 on every route with a slug (found 2026-12-05). It is a bad request, not a server error.
  try {
    decodeURIComponent(request.nextUrl.pathname)
  } catch {
    return new NextResponse('Bad Request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }

  const host = request.headers.get('host') ?? ''

  // 301 every other host of ours (apex, the old 6figjobs.com) to the same path on the canonical host. Only page loads
  // (GET/HEAD outside /api/): a 301 turns a POST into a GET in most clients and Stripe does not follow redirects, so
  // webhooks, cron calls and the MCP endpoint keep answering on every host.
  const { pathname: requestPath } = request.nextUrl
  if ((request.method === 'GET' || request.method === 'HEAD') && !requestPath.startsWith('/api/')) {
    const target = canonicalHostFor(host, new URL(getSiteUrl()).host)
    if (target) {
      const url = request.nextUrl.clone()
      url.protocol = 'https:'
      url.host = target
      url.port = ''
      return NextResponse.redirect(url, { status: 301 })
    }
  }

  // Command-line tools and scraping libraries get a 403 on the job pages; search engines and link previews never do.
  const scrapeBlock = guardJobPage(request, request.nextUrl.pathname)
  if (scrapeBlock) return new NextResponse(scrapeBlock.body, { status: scrapeBlock.status, headers: scrapeBlock.headers })

  const goneResponse = await handleJobDetailStatus(request)
  // Count page loads by AI crawlers (ChatGPT-User, OAI-SearchBot, PerplexityBot ...); nothing for anyone else.
  recordAiCrawlerHit({
    userAgent: request.headers.get('user-agent'),
    method: request.method,
    pathname: request.nextUrl.pathname,
    gone: goneResponse !== null,
  })
  if (goneResponse) return goneResponse

  const normalizedRoleQueryRedirect = normalizeLegacyRoleQuery(request)
  if (normalizedRoleQueryRedirect) return normalizedRoleQueryRedirect

  const { pathname } = request.nextUrl

  if (!pathname.startsWith(ADMIN_ROOT)) {
    const queryEnforcement = enforceQueryAllowlist(request)
    if (queryEnforcement) return queryEnforcement
    return NextResponse.next()
  }

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next()
  }

  // The cookie must carry a valid, unexpired signature that names an account, not merely exist (found 2026-11-24: any
  // value passed here, and a client-router request can make Next skip the dashboard layout's session check, so a page
  // could render for a forged cookie). Each admin page also checks the full session itself (requireAdmin).
  const token = request.cookies.get('admin_session')?.value
  if (!token || !verifySessionToken(token) || !sessionAccount(token)) {
    return NextResponse.redirect(new URL(`${ADMIN_ROOT}/login`, request.url))
  }

  return NextResponse.next()
}
