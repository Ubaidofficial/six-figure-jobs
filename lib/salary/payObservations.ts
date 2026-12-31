// lib/salary/payObservations.ts
//
// Step B of the salary pages (owner's choice "A now and B after", 2026-12-04; built 2026-12-05): pay from EVERY posting
// with stated yearly pay, not only the ones we list. We list jobs that pay the local six-figure floor (€80k, £75k, $100k),
// so the salary pages could only describe the top of the market and had to say "not the average". A posting below the
// floor is still rejected as a job (lib/jobs/salaryPublicationGate.ts), but its pay is now kept in PayObservation, and a
// salary page shows "all posted pay" figures (average, median, middle half) once it has enough of both kinds.
//
// What is kept: only postings the ingest rejects for pay below the floor, with yearly pay in a currency that has a
// threshold, a country, and full-time terms. Interns, junior titles, part-time and contract roles are already turned away
// before the pay is read (as for listings), so the figures describe the same kinds of jobs as our listings, at every pay
// level. The company job boards (Greenhouse, Lever, Workday, Ashby ...) and a few job boards (4 Day Week ...) send such
// postings; freehire is asked for pay at the floor and up, so it never does. The scrape of 2026-12-03 (run 47048587653,
// stopped at its 2-hour limit) logged about 16,000 rejections for pay below the floor: 12,788 in USD, 1,045 EUR, 861 CAD,
// 522 GBP, 212 AUD. Writes go in batches (one statement per 100 postings, off the ingest's path), so they do not slow it.
//
// Pure rules first (testable without a database), then the writer and the reader; neither ever throws, so a missing table
// (before the migration is applied) costs nothing but the figures.

import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'

import { memoAsync, stableKey } from '../cache/memo'
import { getHighSalaryThresholdAnnual } from '../currency/thresholds'
import { percentile } from '../jobs/salarySnapshot'
import { prisma } from '../prisma'
import { formatPay } from './roleGuideContent'

/** A posting counts while a scrape has seen it within this many days (the job board scrape runs three times a week). */
export const OBSERVATION_WINDOW_DAYS = 14
/** Fewest postings the "all posted pay" figures may rest on, and how many of them must be below the floor. */
export const MIN_ALL_PAY_POSTINGS = 10
export const MIN_BELOW_FLOOR_POSTINGS = 3

export type PayObservationArgs = {
  rejection: string | null
  source: string
  externalId: string
  companyId: string | null
  title: string
  roleSlug: string | null
  countryCode: string | null
  citySlug: string | null
  currency: string | null
  interval: string | null
  minAnnual: number | bigint | null
  maxAnnual: number | bigint | null
  experienceLevel: string | null
}

export type PayObservationRow = {
  source: string
  externalId: string
  companyId: string | null
  title: string
  roleSlug: string | null
  countryCode: string
  citySlug: string | null
  currency: string
  minAnnual: bigint
  maxAnnual: bigint | null
  experienceLevel: string | null
}

const toNumber = (v: number | bigint | null): number | null => (v == null ? null : Number(v))

/**
 * Pure: the row to keep for a posting the ingest rejected, or null when it is not one to keep: rejected for something other
 * than pay below the floor, pay not yearly, a currency without a threshold, no country, or a range that does not read as
 * a yearly salary (a top more than 3 times the bottom, or a bottom under a tenth of the floor, which is a monthly or
 * hourly figure read as yearly).
 */
export function buildPayObservation(a: PayObservationArgs): PayObservationRow | null {
  if (!a.rejection?.startsWith('salary-min-below')) return null
  if ((a.interval ?? 'year') !== 'year') return null
  const currency = a.currency?.trim().toUpperCase() ?? ''
  const threshold = getHighSalaryThresholdAnnual(currency)
  if (!currency || threshold == null) return null
  if (!a.countryCode || !a.externalId) return null
  const min = toNumber(a.minAnnual)
  const max = toNumber(a.maxAnnual)
  if (min == null || !Number.isFinite(min) || min < threshold / 10 || min >= threshold) return null
  if (max != null && (!Number.isFinite(max) || max < min || max > min * 3)) return null
  return {
    source: a.source,
    externalId: a.externalId,
    companyId: a.companyId,
    title: a.title.slice(0, 300),
    roleSlug: a.roleSlug,
    countryCode: a.countryCode.toUpperCase(),
    citySlug: a.citySlug,
    currency,
    minAnnual: BigInt(Math.round(min)),
    maxAnnual: max == null ? null : BigInt(Math.round(max)),
    experienceLevel: a.experienceLevel,
  }
}

let warned = false
const BATCH_SIZE = 100
const pending: PayObservationRow[] = []
let flushing: Promise<void> | null = null

/**
 * Keeps the posting's pay: queued, then written in batches of BATCH_SIZE in the background (insert, or move lastSeenAt and
 * the figures). Call flushPayObservations() before the process ends. Never throws: a failed batch is logged once.
 */
export async function recordPayObservation(args: PayObservationArgs): Promise<void> {
  const row = buildPayObservation(args)
  if (!row) return
  pending.push(row)
  if (pending.length >= BATCH_SIZE && !flushing) {
    flushing = writePending().finally(() => {
      flushing = null
    })
  }
}

/** Writes every queued posting (waits for a batch already being written). */
export async function flushPayObservations(): Promise<void> {
  if (flushing) await flushing
  await writePending()
}

async function writePending(): Promise<void> {
  while (pending.length > 0) {
    // One row per posting in a statement: ON CONFLICT cannot update the same row twice.
    const batch = [...new Map(pending.splice(0, BATCH_SIZE).map((r) => [`${r.source}\u0000${r.externalId}`, r])).values()]
    try {
      await prisma.$executeRaw`
        INSERT INTO "PayObservation" ("id", "source", "externalId", "companyId", "title", "roleSlug", "countryCode", "citySlug",
          "currency", "minAnnual", "maxAnnual", "experienceLevel")
        VALUES ${Prisma.join(
          batch.map(
            (r) =>
              Prisma.sql`(${randomUUID()}, ${r.source}, ${r.externalId}, ${r.companyId}, ${r.title}, ${r.roleSlug}, ${r.countryCode},
                ${r.citySlug}, ${r.currency}, ${r.minAnnual}, ${r.maxAnnual}, ${r.experienceLevel})`,
          ),
        )}
        ON CONFLICT ("source", "externalId") DO UPDATE SET
          "companyId" = EXCLUDED."companyId", "title" = EXCLUDED."title", "roleSlug" = EXCLUDED."roleSlug",
          "countryCode" = EXCLUDED."countryCode", "citySlug" = EXCLUDED."citySlug", "currency" = EXCLUDED."currency",
          "minAnnual" = EXCLUDED."minAnnual", "maxAnnual" = EXCLUDED."maxAnnual",
          "experienceLevel" = EXCLUDED."experienceLevel", "lastSeenAt" = now()`
    } catch (error) {
      if (!warned) console.warn('[pay-observation] batch not recorded:', (error as Error)?.message ?? error)
      warned = true
    }
  }
}

export type AllPayFigures = {
  /** Postings counted: our listings plus the postings below the floor. */
  count: number
  /** Of them, below the floor. */
  below: number
  mean: number
  median: number
  p25: number
  p75: number
}

/** Pure: midpoints of the listings and of the postings below the floor to the figures; null below the minimums. */
export function summarizeAllPay(listed: number[], below: number[]): AllPayFigures | null {
  if (below.length < MIN_BELOW_FLOOR_POSTINGS || listed.length + below.length < MIN_ALL_PAY_POSTINGS) return null
  const all = [...listed, ...below].sort((a, b) => a - b)
  return {
    count: all.length,
    below: below.length,
    mean: Math.round(all.reduce((s, v) => s + v, 0) / all.length),
    median: percentile(all, 0.5),
    p25: percentile(all, 0.25),
    p75: percentile(all, 0.75),
  }
}

export type BelowFloorQuery = { roleSlug?: string | null; countryCode: string; citySlug?: string | null; currency: string }

/**
 * Midpoints of the postings below the floor seen in the last OBSERVATION_WINDOW_DAYS, with the page's own location and
 * currency, and its role matched as the listings are (the role slug equal to or containing it). [] on any failure.
 */
export function loadBelowFloorPay(q: BelowFloorQuery): Promise<number[]> {
  return memoAsync(stableKey('below-floor-pay', q.roleSlug ?? null, q.countryCode, q.citySlug ?? null, q.currency), 10 * 60 * 1000, async () => {
    try {
      const rows = await prisma.payObservation.findMany({
        where: {
          countryCode: q.countryCode.toUpperCase(),
          currency: q.currency,
          lastSeenAt: { gte: new Date(Date.now() - OBSERVATION_WINDOW_DAYS * 24 * 60 * 60 * 1000) },
          ...(q.citySlug ? { citySlug: q.citySlug } : {}),
          ...(q.roleSlug ? { roleSlug: { contains: q.roleSlug } } : {}),
        },
        select: { minAnnual: true, maxAnnual: true },
        take: 20_000,
      })
      return rows.map((r) => (r.maxAnnual == null ? Number(r.minAnnual) : (Number(r.minAnnual) + Number(r.maxAnnual)) / 2))
    } catch {
      return []
    }
  })
}

/**
 * Pure: the "all posted pay" sentence. `subject` is what the postings are ("Software Engineer postings", "postings"),
 * `place` where ("in Madrid").
 */
export function describeAllPay(a: { subject: string; place: string; bandLabel: string; figures: AllPayFigures; currency: string }): string {
  const { figures: f, currency: c } = a
  const pay = (v: number) => formatPay(v, c)
  return `Across all ${f.count.toLocaleString('en-US')} ${a.subject} ${a.place} with stated yearly pay that we saw in the last ${OBSERVATION_WINDOW_DAYS} days (${f.below.toLocaleString('en-US')} of them below ${a.bandLabel.replace(/\+/g, '')}, which we do not list), the average is ${pay(f.mean)} a year and the median ${pay(f.median)}; the middle half pay ${pay(f.p25)} to ${pay(f.p75)}.`
}
