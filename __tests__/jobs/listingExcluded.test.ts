import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildGlobalExclusionsWhere,
  buildWhere,
  EXCLUDED_EMPLOYMENT_TOKENS,
  EXCLUDED_TITLE_TOKENS,
} from '../../lib/jobs/queryJobs'

// The database decides Job.listingExcluded (function "job_listing_excluded" in this migration); the token lists in
// lib/jobs/queryJobs.ts are the documented rule. A token added to one and not the other would silently change which jobs
// listings show, so the two must stay equal.
const MIGRATION = readFileSync(
  join(__dirname, '../../prisma/migrations/20261130010000_add_job_listing_excluded/migration.sql'),
  'utf8',
)

/** The ILIKE ANY (ARRAY[...]) lists applied to one argument of job_listing_excluded, as plain tokens. */
function tokensFor(argument: string): string[][] {
  const pattern = new RegExp(`${argument} ILIKE ANY \\(ARRAY\\[([^\\]]*)\\]\\)`, 'g')
  return [...MIGRATION.matchAll(pattern)].map((m) =>
    [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((t) => {
      const raw = t[1].replace(/''/g, "'")
      expect(raw.startsWith('%') && raw.endsWith('%')).toBe(true) // "contains", as Prisma's contains filter
      return raw.slice(1, -1)
    }),
  )
}

describe('Job.listingExcluded rule', () => {
  it('uses the same title tokens as EXCLUDED_TITLE_TOKENS', () => {
    expect(tokensFor('title')).toEqual([EXCLUDED_TITLE_TOKENS])
  })

  it('uses the same employment tokens as EXCLUDED_EMPLOYMENT_TOKENS for type and employmentType', () => {
    expect(tokensFor('job_type')).toEqual([EXCLUDED_EMPLOYMENT_TOKENS])
    expect(tokensFor('employment_type')).toEqual([EXCLUDED_EMPLOYMENT_TOKENS])
  })

  it('never excludes a job for a NULL type or employmentType (each check is wrapped in COALESCE ..., false)', () => {
    expect(MIGRATION).toMatch(/COALESCE\(job_type ILIKE ANY/)
    expect(MIGRATION).toMatch(/COALESCE\(employment_type ILIKE ANY/)
  })

  it('is kept current by a trigger on insert and on changes to title, type and employmentType', () => {
    expect(MIGRATION).toMatch(/BEFORE INSERT OR UPDATE OF "title", "type", "employmentType" ON "Job"/)
  })
})

describe('listing queries use the column', () => {
  it('buildGlobalExclusionsWhere filters on listingExcluded only', () => {
    expect(buildGlobalExclusionsWhere()).toEqual({ listingExcluded: false })
  })

  it('buildWhere applies it and no title text checks', () => {
    const where = buildWhere({}) as any
    expect(where.AND).toContainEqual({ listingExcluded: false })
    const text = JSON.stringify(where, (_key, value) => (typeof value === 'bigint' ? String(value) : value))
    expect(text).not.toMatch(/"not":\{"contains"/)
  })
})
