// scripts/expireHourlyFreehireJobs.ts
//
// Expires live freehire jobs whose yearly pay is an hourly rate multiplied out (isAnnualizedHourlyPay in
// lib/scrapers/freehire.ts, added 2026-11-29). New ones are no longer imported, but the ones stored before stay live:
// freehire's closed-job check refreshes every job freehire still lists (lib/scrapers/freehireClosedCheck.ts), so the
// 7-day expiry never reaches them. Expiry goes through lib/jobs/expiry.ts (404, sitemap, Google URL_DELETED notice).
//
// A dry run unless --apply is passed; the dry run lists every job it would expire.
//   npx tsx scripts/expireHourlyFreehireJobs.ts [--apply]
import { expireJobsByIds } from '../lib/jobs/expiry'
import { prisma } from '../lib/prisma'
import { isAnnualizedHourlyPay } from '../lib/scrapers/freehire'

const apply = process.argv.includes('--apply')
const BATCH = 1000

async function main() {
  const toExpire: string[] = []
  let looked = 0
  let cursor: string | undefined
  for (;;) {
    const jobs = await prisma.job.findMany({
      where: { isExpired: false, source: 'board:freehire' },
      select: { id: true, title: true, company: true, descriptionHtml: true, minAnnual: true, maxAnnual: true, salaryMin: true, salaryMax: true },
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    if (jobs.length === 0) break
    cursor = jobs[jobs.length - 1].id
    for (const job of jobs) {
      looked++
      const min = job.minAnnual ?? job.salaryMin
      const max = job.maxAnnual ?? job.salaryMax
      if (min == null) continue
      if (!isAnnualizedHourlyPay({ title: job.title, description: job.descriptionHtml }, Number(min), max == null ? null : Number(max))) continue
      toExpire.push(job.id)
      console.log(`${job.id} | ${job.title} — ${job.company} | ${min}-${max ?? ''}`)
    }
  }
  const expired = apply && toExpire.length ? (await expireJobsByIds(toExpire)).expired : 0
  console.log(`\nlooked at ${looked} live freehire jobs | hourly pay multiplied out: ${toExpire.length}${apply ? ` (expired ${expired})` : ' (dry run: nothing expired)'}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
