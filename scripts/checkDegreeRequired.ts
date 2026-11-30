// scripts/checkDegreeRequired.ts
//
// Read-only. Checks that Job.degreeRequired (set by the database, migration 20261130020000_add_job_degree_required)
// agrees on every row with the rule in lib/jobs/degreeRequirement.ts, recomputed here from DEGREE_PHRASES and
// DEGREE_OPTIONAL_PHRASES. Exits 1 on any mismatch and prints up to 5 example ids. Reads every description (about a
// minute in production). Workflow "database performance" runs it.

import { appendFileSync } from 'node:fs'
import 'dotenv/config'

type Row = { total: bigint; required: bigint; mismatches: bigint; examples: string[] | null }

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const { prisma } = await import('../lib/prisma')
  const { DEGREE_PHRASES, DEGREE_OPTIONAL_PHRASES, phrasesRegex } = await import('../lib/jobs/degreeRequirement')

  const [row] = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY') // must be the first statement in the transaction
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '5min'`)
      return (await tx.$queryRawUnsafe(
        `WITH j AS (
           SELECT "id", "degreeRequired",
             COALESCE("descriptionHtml" ~* $1 AND NOT "descriptionHtml" ~* $2, false) AS "rule"
           FROM "Job"
         )
         SELECT count(*) AS total,
           count(*) FILTER (WHERE "degreeRequired") AS required,
           count(*) FILTER (WHERE "degreeRequired" <> "rule") AS mismatches,
           (array_agg("id") FILTER (WHERE "degreeRequired" <> "rule"))[1:5] AS examples
         FROM j`,
        phrasesRegex(DEGREE_PHRASES),
        phrasesRegex(DEGREE_OPTIONAL_PHRASES),
      )) as Row[]
    },
    { timeout: 6 * 60 * 1000 },
  )

  const ok = Number(row.mismatches) === 0
  const report = [
    '## Job.degreeRequired check',
    '',
    `${row.total} jobs, ${row.required} marked as requiring a degree. ${
      ok ? 'The column agrees with lib/jobs/degreeRequirement.ts on every row.' : `MISMATCH on ${row.mismatches} rows, e.g. ${(row.examples ?? []).join(', ')}`
    }`,
    '',
  ].join('\n')
  console.log(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)
  await prisma.$disconnect()
  if (!ok) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
