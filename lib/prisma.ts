// lib/prisma.ts
import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient
}

function addUrlParam(url: string, key: string, value: string | undefined): string {
  if (!url || !value) return url
  const pattern = new RegExp(`[?&]${key}=`)
  if (pattern.test(url)) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}${key}=${encodeURIComponent(value)}`
}

const isProductionRuntime = process.env.NODE_ENV === 'production'

/**
 * The database address to use. Production prefers POSTGRES_PRISMA_URL, development DATABASE_URL.
 *
 * While `next build` runs, the build URL wins (see buildDatabaseUrl). The database lives on the same VPS as the app (Openship,
 * since 2026-11-14) and the app reaches it at its private address, but Openship's builder is not on that network: with
 * no database at build time, pages that fall back call `connection()` (lib/runtime/fallback.ts), which makes them
 * render on every request instead of from the ISR cache (the homepage lost its cache that way). The build therefore
 * reads through the database's public port, and the running app keeps the private address.
 */
export function pickDatabaseUrl(env: Record<string, string | undefined>): string {
  return buildDatabaseUrl(env) || runtimeDatabaseUrl(env)
}

function runtimeDatabaseUrl(env: Record<string, string | undefined>): string {
  const preferDatabaseUrl = env.NODE_ENV !== 'production' || env.PRISMA_PREFER_DATABASE_URL === '1'
  return preferDatabaseUrl
    ? env.DATABASE_URL || env.POSTGRES_PRISMA_URL || ''
    : env.POSTGRES_PRISMA_URL || env.DATABASE_URL || ''
}

/**
 * The URL for `next build`, else ''. With BUILD_DATABASE_HOST (the public "host:port", not a secret) it is the running
 * app's own URL with only the address replaced, so the build logs in with the credentials that already work at
 * runtime and no second copy of the password exists. (A separate BUILD_DATABASE_URL held a password with unencoded
 * characters and, once encoded, one the database refused, so every build until 2026-11-30 ran without data; it was
 * removed.)
 */
function buildDatabaseUrl(env: Record<string, string | undefined>): string {
  if (env.NEXT_PHASE !== 'phase-production-build') return ''
  const host = env.BUILD_DATABASE_HOST?.trim()
  const runtime = host ? runtimeDatabaseUrl(env) : ''
  return runtime ? withDatabaseHost(runtime, host!) : ''
}

/**
 * The URL with its "host:port" replaced, and TLS required unless it names an sslmode already: the public port is a
 * relay to Postgres, which serves a self-signed certificate (as GitHub Actions connect).
 */
export function withDatabaseHost(url: string, hostPort: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/(?:[\s\S]*@)?)([^/?#@]*)([\s\S]*)$/i.exec(url)
  if (!m) return url
  const rest = m[3]
  const ssl = /[?&]sslmode=/.test(rest) ? '' : `${rest.includes('?') ? '&' : '?'}sslmode=require&sslaccept=accept_invalid_certs`
  return `${m[1]}${hostPort}${rest}${ssl}`
}

const baseUrl = pickDatabaseUrl(process.env)
const usingBuildUrl = Boolean(buildDatabaseUrl(process.env))

if (usingBuildUrl) console.warn('[prisma] build reads the app database URL through BUILD_DATABASE_HOST.')

// The build renders pages in about 7 workers, each with its own pool: 2 connections each (14 in all) so a build never
// takes the connections the live site needs (Postgres allows 100 by default; the app's own pool is 15), and a longer
// wait for one, since a page's queries queue behind each other. PRISMA_* settings are for the running app.
const pooledUrl = addUrlParam(
  addUrlParam(
    baseUrl,
    'connection_limit',
    usingBuildUrl ? '2' : (process.env.PRISMA_CONNECTION_LIMIT ?? (isProductionRuntime ? '15' : '5')),
  ),
  'pool_timeout',
  usingBuildUrl ? '60' : (process.env.PRISMA_POOL_TIMEOUT ?? '10'),
)

// Off unless set (e.g. SLOW_QUERY_LOG_MS=3000): logs `[slow-query] <ms> <SQL without values>` for every query that took that long,
// to tell a database stall from a blocked server (see lib/runtime/stallWatch.ts). Off by default because subscribing to Prisma's
// query event makes it build an event, with every bound value, for each query, a cost not measured here for queries with very
// large lists.
const slowQueryMs = Number(process.env.SLOW_QUERY_LOG_MS) || 0

function createClient(): PrismaClient {
  const datasources = baseUrl ? { db: { url: pooledUrl } } : undefined
  if (!slowQueryMs) {
    return new PrismaClient({ datasources, log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'] })
  }
  const client = new PrismaClient({ datasources, log: [{ emit: 'event', level: 'query' }, 'error'] })
  client.$on('query', (e) => {
    if (e.duration >= slowQueryMs) console.warn(`[slow-query] ${e.duration}ms ${e.query.replace(/\s+/g, ' ').slice(0, 300)}`)
  })
  return client as unknown as PrismaClient
}

export const prisma = globalForPrisma.prisma ?? createClient()

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
