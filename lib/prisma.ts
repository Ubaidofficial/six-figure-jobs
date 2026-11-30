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
 * While `next build` runs, BUILD_DATABASE_URL wins when set. The database lives on the same VPS as the app (Openship,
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
 * runtime and no second copy of the password exists. Otherwise BUILD_DATABASE_URL, credentials encoded. Once its
 * encoding was fixed, BUILD_DATABASE_URL failed on 2026-11-30 with "the provided database credentials for `sixfig`
 * are not valid": its password was not the database's.
 */
function buildDatabaseUrl(env: Record<string, string | undefined>): string {
  if (env.NEXT_PHASE !== 'phase-production-build') return ''
  const host = env.BUILD_DATABASE_HOST?.trim()
  if (host) {
    const runtime = runtimeDatabaseUrl(env)
    return runtime ? withDatabaseHost(runtime, host) : ''
  }
  const raw = env.BUILD_DATABASE_URL?.trim()
  return raw ? encodeUrlCredentials(raw) : ''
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

/**
 * The URL with its user name and password percent-encoded. A password with `#`, `/`, `?` or `@` typed in as-is makes
 * Prisma read part of it as the host and port ("invalid port number in database URL"). Every build from 2026-11-14 to
 * 2026-11-30 failed that way on BUILD_DATABASE_URL (about 34 queries per build), so pages prerendered without data.
 * The credentials run to the last `@`; an already-encoded value comes out the same.
 */
export function encodeUrlCredentials(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([\s\S]*)@([^@]*)$/i.exec(url)
  if (!m) return url
  const [, scheme, credentials, rest] = m
  const encode = (part: string) => {
    let plain = part
    try {
      plain = decodeURIComponent(part)
    } catch {
      // A bare % that is not an escape: encode it as typed.
    }
    return encodeURIComponent(plain)
  }
  const colon = credentials.indexOf(':')
  const encoded = colon < 0 ? encode(credentials) : `${encode(credentials.slice(0, colon))}:${encode(credentials.slice(colon + 1))}`
  return `${scheme}${encoded}@${rest}`
}

/** What is wrong with a database URL's shape, in words that never include the URL; null when nothing is found. */
export function describeDatabaseUrlProblem(raw: string, encoded: string): string | null {
  const notes: string[] = []
  if (raw !== encoded) notes.push('its user name or password had characters that must be percent-encoded; they are encoded now')
  const hostPort = (/@([^@]*)$/.exec(encoded)?.[1] ?? '').split(/[/?#]/)[0]
  const port = hostPort.startsWith('[') ? hostPort.split(']:')[1] : hostPort.split(':')[1]
  if (port !== undefined && !/^\d+$/.test(port)) notes.push('its port is not a number (a placeholder such as ${PORT}?)')
  return notes.length ? notes.join('; ') : null
}

const baseUrl = pickDatabaseUrl(process.env)
const usingBuildUrl = Boolean(buildDatabaseUrl(process.env))

if (usingBuildUrl && process.env.BUILD_DATABASE_HOST?.trim()) {
  console.warn('[prisma] build reads the app database URL through BUILD_DATABASE_HOST.')
} else if (usingBuildUrl) {
  const problem = describeDatabaseUrlProblem(process.env.BUILD_DATABASE_URL!.trim(), baseUrl)
  if (problem) console.warn(`[prisma] BUILD_DATABASE_URL: ${problem}.`)
}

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
