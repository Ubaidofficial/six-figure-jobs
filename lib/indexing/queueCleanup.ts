// lib/indexing/queueCleanup.ts
//
// Queued Google Indexing API rows the worker can never send.
//
// A row's URL is fixed when it is queued. Rows queued before the canonical domain moved from www.6figjobs.com to
// www.sixfigurejobs.net (2026-11-22) still carry the old domain, and validateJobIndexingUrl (lib/indexing/safetyGates.ts)
// rejects every one of them with origin_mismatch. Removals are read oldest first, so from the move until 2026-11-30 the
// worker picked 36 of those each day, skipped them all and sent no removal at all.
//
// They are not rewritten to the new domain: a row keeps the old domain only if the job was not queued again after the
// move (a new enqueue rewrites the URL of a pending row), so the job was already gone before the move and Google never
// saw it as a live page at www.sixfigurejobs.net. The old URL now 301s to the new one, which is a 404, and Google
// drops it when it next crawls. So the worker marks such rows skipped and leaves them out of every batch.
//
// Page updates (URL_UPDATED) for jobs that have since expired or been deleted are retired too (owner's decision,
// 2026-11-30); see retireExpiredJobUpdates.

import { Prisma } from '@prisma/client'

/** LIKE pattern for every URL on `origin` (its own `%`, `_` and `\` escaped). */
export function canonicalUrlLikePattern(origin: string): string {
  return `${origin.replace(/[\\%_]/g, '\\$&')}/%`
}

/** Error text stored on a row retired by retireOffOriginRows. */
export function offOriginError(origin: string): string {
  return `Retired: URL is not on the canonical origin ${origin} (queued before the domain move)`
}

type RawDb = {
  $executeRaw: (query: Prisma.Sql) => Promise<number>
  $queryRaw: <T = unknown>(query: Prisma.Sql) => Promise<T>
}

/**
 * Pending rows whose URL is not on `origin`: counted, and marked skipped unless `dryRun`.
 * The dedupe key moves off `<jobId>:<type>:pending` (as the worker does for any row it skips), so the job can be queued
 * again with a URL on the canonical origin.
 */
export async function retireOffOriginRows(
  db: RawDb,
  opts: { origin: string; dryRun: boolean },
): Promise<number> {
  const pattern = canonicalUrlLikePattern(opts.origin)
  if (opts.dryRun) {
    const rows = await db.$queryRaw<Array<{ n: bigint | number }>>(Prisma.sql`
      SELECT count(*) AS n FROM "JobIndexingQueue" WHERE status = 'pending' AND url NOT LIKE ${pattern}
    `)
    return Number(rows[0]?.n ?? 0)
  }
  return db.$executeRaw(Prisma.sql`
    UPDATE "JobIndexingQueue"
    SET status = 'skipped',
        "lastError" = ${offOriginError(opts.origin)},
        "dedupeKey" = "jobId" || ':' || type || ':skipped:' || id,
        "updatedAt" = now()
    WHERE status = 'pending' AND url NOT LIKE ${pattern}
  `)
}

/** Error text stored on a row retired by retireExpiredJobUpdates. */
export const EXPIRED_JOB_UPDATE_ERROR = 'Retired: job is expired or no longer exists'

/**
 * Pending URL_UPDATED rows whose job is expired or no longer in the database: counted, and marked skipped unless
 * `dryRun`. verifyJobIndexingUpdateSafety rejects exactly these at send time (job_is_marked_expired,
 * job_not_found_in_db), and updates are read newest first, so each one picked wasted a slot of the day (the 2026-11-30
 * dry run counted about 4,650, about 290 of them queued that day). The dedupe key is freed as above, so a job that comes
 * back and is queued again gets a new row.
 */
export async function retireExpiredJobUpdates(db: RawDb, opts: { dryRun: boolean }): Promise<number> {
  const stale = Prisma.sql`
    q.status = 'pending' AND q.type = 'URL_UPDATED'
    AND NOT EXISTS (SELECT 1 FROM "Job" j WHERE j.id = q."jobId" AND j."isExpired" = false)
  `
  if (opts.dryRun) {
    const rows = await db.$queryRaw<Array<{ n: bigint | number }>>(
      Prisma.sql`SELECT count(*) AS n FROM "JobIndexingQueue" q WHERE ${stale}`,
    )
    return Number(rows[0]?.n ?? 0)
  }
  return db.$executeRaw(Prisma.sql`
    UPDATE "JobIndexingQueue" q
    SET status = 'skipped',
        "lastError" = ${EXPIRED_JOB_UPDATE_ERROR},
        "dedupeKey" = q."jobId" || ':' || q.type || ':skipped:' || q.id,
        "updatedAt" = now()
    WHERE ${stale}
  `)
}

export type BacklogGroup = {
  type: string
  onOrigin: boolean
  job: 'live' | 'expired' | 'gone'
  announced: boolean
  age: string
  n: number
}

/**
 * The pending queue in groups: type, whether the URL is on `origin`, the job's state, whether Google was ever sent a
 * URL_UPDATED for the job (`announced`), and how long ago the row was queued.
 */
export async function summarizePendingBacklog(db: RawDb, origin: string): Promise<BacklogGroup[]> {
  const pattern = canonicalUrlLikePattern(origin)
  const rows = await db.$queryRaw<Array<Omit<BacklogGroup, 'n'> & { n: bigint | number }>>(Prisma.sql`
    WITH announced AS (
      SELECT DISTINCT "jobId" FROM "JobIndexingQueue" WHERE status = 'sent' AND type = 'URL_UPDATED'
    )
    SELECT q.type,
           (q.url LIKE ${pattern}) AS "onOrigin",
           CASE WHEN j.id IS NULL THEN 'gone' WHEN j."isExpired" THEN 'expired' ELSE 'live' END AS job,
           (a."jobId" IS NOT NULL) AS announced,
           CASE WHEN q."createdAt" > now() - interval '1 day' THEN '<1d'
                WHEN q."createdAt" > now() - interval '7 days' THEN '1-7d'
                WHEN q."createdAt" > now() - interval '14 days' THEN '7-14d'
                WHEN q."createdAt" > now() - interval '30 days' THEN '14-30d'
                ELSE '>30d' END AS age,
           count(*) AS n
    FROM "JobIndexingQueue" q
    LEFT JOIN "Job" j ON j.id = q."jobId"
    LEFT JOIN announced a ON a."jobId" = q."jobId"
    WHERE q.status = 'pending'
    GROUP BY 1, 2, 3, 4, 5
    ORDER BY 1, 2 DESC, 3, 4 DESC, 5
  `)
  return rows.map((r) => ({ ...r, n: Number(r.n) }))
}
