import { pickDatabaseUrl, withDatabaseHost } from '../../lib/prisma'

const urls = { DATABASE_URL: 'postgresql://app@db-a/x', POSTGRES_PRISMA_URL: 'postgresql://app@db-b/x' }

describe('pickDatabaseUrl at runtime', () => {
  it('keeps the usual order', () => {
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'production' })).toBe(urls.POSTGRES_PRISMA_URL)
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'development' })).toBe(urls.DATABASE_URL)
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'production', PRISMA_PREFER_DATABASE_URL: '1' })).toBe(urls.DATABASE_URL)
  })

  it('uses the app URL during the build when BUILD_DATABASE_HOST is unset or blank', () => {
    const build = { ...urls, NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' }
    expect(pickDatabaseUrl(build)).toBe(urls.POSTGRES_PRISMA_URL)
    expect(pickDatabaseUrl({ ...build, BUILD_DATABASE_HOST: '  ' })).toBe(urls.POSTGRES_PRISMA_URL)
  })
})

// The builder cannot reach the private database address; without a database at build time pages prerendered without data
// or became pages rendered on every request. BUILD_DATABASE_HOST makes the build use the app's own working URL, with only
// the address swapped. A separate BUILD_DATABASE_URL (removed 2026-11-30) never worked: its password was wrong.
describe('BUILD_DATABASE_HOST', () => {
  const env = {
    NODE_ENV: 'production',
    NEXT_PHASE: 'phase-production-build',
    POSTGRES_PRISMA_URL: 'postgresql://sixfig:pa%23ss@postgres:5432/sixfig?schema=public',
    DATABASE_URL: 'postgresql://sixfig:pa%23ss@postgres:5432/sixfig',
    BUILD_DATABASE_HOST: '203.0.113.5:5433',
  }

  it('uses the app URL with the public address and TLS', () => {
    expect(pickDatabaseUrl(env)).toBe(
      'postgresql://sixfig:pa%23ss@203.0.113.5:5433/sixfig?schema=public&sslmode=require&sslaccept=accept_invalid_certs',
    )
    expect(pickDatabaseUrl({ ...env, PRISMA_PREFER_DATABASE_URL: '1' })).toBe(
      'postgresql://sixfig:pa%23ss@203.0.113.5:5433/sixfig?sslmode=require&sslaccept=accept_invalid_certs',
    )
  })

  it('only during the build', () => {
    expect(pickDatabaseUrl({ ...env, NEXT_PHASE: 'phase-production-server' })).toBe(env.POSTGRES_PRISMA_URL)
  })

  it('ignores the removed BUILD_DATABASE_URL', () => {
    const stale = 'postgresql://sixfig:stale@203.0.113.5:5433/sixfig'
    expect(pickDatabaseUrl({ ...env, BUILD_DATABASE_URL: stale })).toBe(pickDatabaseUrl(env))
    const { BUILD_DATABASE_HOST: _unused, ...noHost } = env
    expect(pickDatabaseUrl({ ...noHost, BUILD_DATABASE_URL: stale })).toBe(env.POSTGRES_PRISMA_URL)
  })

  it('keeps an sslmode the URL already names, and swaps the address of a URL without credentials', () => {
    expect(withDatabaseHost('postgresql://u:p@postgres:5432/d?sslmode=disable', 'h:1')).toBe('postgresql://u:p@h:1/d?sslmode=disable')
    expect(withDatabaseHost('postgresql://postgres:5432/d', 'h:1')).toBe('postgresql://h:1/d?sslmode=require&sslaccept=accept_invalid_certs')
  })
})
