// lib/scrapers/ingestByCompany.ts
import { ingestBoardJob, type BoardJobInput } from '../jobs/ingestBoardJob'
import { addBoardIngestResult, type ScraperStats } from './scraperStats'

// Companies written to the database at once. Below the 5-connection Prisma pool the sync scripts get outside production
// (lib/prisma.ts), so no write waits for a free connection.
export const INGEST_CONCURRENCY = 4

/**
 * Writes a board's jobs through the normal ingest, a few companies at a time, adding each result to `stats`.
 * Each ingest waits on many sequential database round trips (about 1-1.6 s a job from GitHub's runners to the database in
 * Europe), so one at a time the full freehire sync ran past its 150-minute job limit on 2026-11-18. One company's jobs
 * stay in order, so two of them never race to create the same company.
 */
export async function ingestByCompany(board: string, inputs: BoardJobInput[], stats: ScraperStats): Promise<void> {
  const groups = new Map<string, BoardJobInput[]>()
  for (const input of inputs) {
    const key = (input.rawCompanyName ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '') || `#${input.externalId}`
    groups.set(key, [...(groups.get(key) ?? []), input])
  }
  const queue = [...groups.values()]
  await Promise.all(
    Array.from({ length: Math.min(INGEST_CONCURRENCY, queue.length) }, async () => {
      for (let group = queue.shift(); group; group = queue.shift()) {
        for (const input of group) addBoardIngestResult(stats, await ingestBoardJob(board, input))
      }
    }),
  )
}
