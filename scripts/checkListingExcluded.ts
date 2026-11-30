// scripts/checkListingExcluded.ts
//
// Read-only. Checks that Job.listingExcluded (set by the database, migration 20261130010000_add_job_listing_excluded)
// agrees with the text rule it replaced (buildGlobalExclusionsTextWhere) on every row, both ways. Exits 1 on any
// mismatch and prints up to 5 example ids per direction. Workflow "database performance" runs it.

import { appendFileSync } from 'node:fs'
import 'dotenv/config'

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const { prisma } = await import('../lib/prisma')
  const { buildGlobalExclusionsTextWhere } = await import('../lib/jobs/queryJobs')
  const textKeeps = buildGlobalExclusionsTextWhere()

  const [total, excluded, flaggedButTextKeeps, notFlaggedButTextExcludes] = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY') // must be the first statement in the transaction
      return Promise.all([
        tx.job.count(),
        tx.job.count({ where: { listingExcluded: true } }),
        tx.job.findMany({ where: { listingExcluded: true, AND: [textKeeps] }, select: { id: true }, take: 5 }),
        tx.job.findMany({ where: { listingExcluded: false, NOT: [textKeeps] }, select: { id: true }, take: 5 }),
      ])
    },
    { timeout: 5 * 60 * 1000 },
  )

  const ok = flaggedButTextKeeps.length === 0 && notFlaggedButTextExcludes.length === 0
  const report = [
    '## Job.listingExcluded check',
    '',
    `${total} jobs, ${excluded} excluded from listings. ${ok ? 'The column agrees with the text rule on every row.' : 'MISMATCH:'}`,
    ...(flaggedButTextKeeps.length
      ? [`- excluded by the column, kept by the text rule (first 5): ${flaggedButTextKeeps.map((j) => j.id).join(', ')}`]
      : []),
    ...(notFlaggedButTextExcludes.length
      ? [`- kept by the column, excluded by the text rule (first 5): ${notFlaggedButTextExcludes.map((j) => j.id).join(', ')}`]
      : []),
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
