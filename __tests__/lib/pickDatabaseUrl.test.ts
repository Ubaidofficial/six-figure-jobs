import { describeDatabaseUrlProblem, encodeUrlCredentials, pickDatabaseUrl, withDatabaseHost } from '../../lib/prisma'

const urls = { DATABASE_URL: 'postgresql://app@db-a/x', POSTGRES_PRISMA_URL: 'postgresql://app@db-b/x', BUILD_DATABASE_URL: 'postgresql://app@public:5433/x' }

// The builder cannot reach the private database address; without a database at build time the homepage became a page
// rendered on every request (2026-11-14). BUILD_DATABASE_URL is used only while `next build` runs.
describe('pickDatabaseUrl', () => {
  it('uses BUILD_DATABASE_URL only during the production build', () => {
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' })).toBe(urls.BUILD_DATABASE_URL)
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'production', NEXT_PHASE: 'phase-production-server' })).toBe(urls.POSTGRES_PRISMA_URL)
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'production' })).toBe(urls.POSTGRES_PRISMA_URL)
  })

  it('keeps the old order when BUILD_DATABASE_URL is unset or blank', () => {
    const { BUILD_DATABASE_URL: _unused, ...rest } = urls
    expect(pickDatabaseUrl({ ...rest, NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' })).toBe(urls.POSTGRES_PRISMA_URL)
    expect(pickDatabaseUrl({ ...urls, BUILD_DATABASE_URL: '  ', NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' })).toBe(urls.POSTGRES_PRISMA_URL)
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'development' })).toBe(urls.DATABASE_URL)
    expect(pickDatabaseUrl({ ...urls, NODE_ENV: 'production', PRISMA_PREFER_DATABASE_URL: '1' })).toBe(urls.DATABASE_URL)
  })
})

// Every build from 2026-11-14 to 2026-11-30 failed on BUILD_DATABASE_URL with "invalid port number in database URL",
// which Prisma gives for a password with #, / or ? left unencoded (reproduced locally), so pages prerendered without data.
describe('encodeUrlCredentials', () => {
  const build = (url: string) => pickDatabaseUrl({ BUILD_DATABASE_URL: url, NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' })

  it.each([
    ['#', 'postgresql://sixfig:ab#cd@203.0.113.5:5433/sixfig?sslmode=require', 'postgresql://sixfig:ab%23cd@203.0.113.5:5433/sixfig?sslmode=require'],
    ['/', 'postgresql://sixfig:ab/cd@203.0.113.5:5433/sixfig', 'postgresql://sixfig:ab%2Fcd@203.0.113.5:5433/sixfig'],
    ['?', 'postgresql://sixfig:ab?cd@203.0.113.5:5433/sixfig', 'postgresql://sixfig:ab%3Fcd@203.0.113.5:5433/sixfig'],
    ['@', 'postgresql://sixfig:a@b@203.0.113.5:5433/sixfig', 'postgresql://sixfig:a%40b@203.0.113.5:5433/sixfig'],
    ['a bare %', 'postgresql://sixfig:50%off@203.0.113.5:5433/sixfig', 'postgresql://sixfig:50%25off@203.0.113.5:5433/sixfig'],
  ])('encodes a password with %s in BUILD_DATABASE_URL', (_c, raw, expected) => {
    expect(build(raw)).toBe(expected)
    expect(new URL(expected).port).toBe('5433')
  })

  it('leaves a well-formed or already-encoded URL as it is', () => {
    for (const url of ['postgresql://sixfig:abc123@203.0.113.5:5433/sixfig?sslmode=require', 'postgresql://sixfig:ab%23cd@203.0.113.5:5433/sixfig', 'postgresql://app@public:5433/x']) {
      expect(encodeUrlCredentials(url)).toBe(url)
    }
  })

  it('does not touch the running app’s URLs', () => {
    const odd = 'postgresql://sixfig:ab#cd@postgres:5432/sixfig'
    expect(pickDatabaseUrl({ POSTGRES_PRISMA_URL: odd, NODE_ENV: 'production' })).toBe(odd)
  })
})

describe('describeDatabaseUrlProblem', () => {
  it('says what was wrong without repeating the URL', () => {
    const raw = 'postgresql://sixfig:s3cr#t@203.0.113.5:5433/sixfig'
    const note = describeDatabaseUrlProblem(raw, encodeUrlCredentials(raw))!
    expect(note).toMatch(/percent-encoded/)
    expect(note).not.toMatch(/s3cr|203\.0\.113/)
    expect(describeDatabaseUrlProblem('postgresql://u:p@h:${PORT}/d', 'postgresql://u:p@h:${PORT}/d')).toMatch(/port is not a number/)
    expect(describeDatabaseUrlProblem('postgresql://u:p@h:5433/d', 'postgresql://u:p@h:5433/d')).toBeNull()
  })
})

// After the encoding fix, BUILD_DATABASE_URL still failed (2026-11-30): "the provided database credentials for `sixfig`
// are not valid". BUILD_DATABASE_HOST makes the build use the app's own working URL, with only the address swapped.
describe('BUILD_DATABASE_HOST', () => {
  const env = {
    NODE_ENV: 'production',
    NEXT_PHASE: 'phase-production-build',
    POSTGRES_PRISMA_URL: 'postgresql://sixfig:pa%23ss@postgres:5432/sixfig?schema=public',
    DATABASE_URL: 'postgresql://sixfig:pa%23ss@postgres:5432/sixfig',
    BUILD_DATABASE_URL: 'postgresql://sixfig:stale@203.0.113.5:5433/sixfig',
    BUILD_DATABASE_HOST: '203.0.113.5:5433',
  }

  it('uses the app URL with the public address and TLS, ahead of BUILD_DATABASE_URL', () => {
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

  it('keeps an sslmode the URL already names, and swaps the address of a URL without credentials', () => {
    expect(withDatabaseHost('postgresql://u:p@postgres:5432/d?sslmode=disable', 'h:1')).toBe('postgresql://u:p@h:1/d?sslmode=disable')
    expect(withDatabaseHost('postgresql://postgres:5432/d', 'h:1')).toBe('postgresql://h:1/d?sslmode=require&sslaccept=accept_invalid_certs')
  })
})
