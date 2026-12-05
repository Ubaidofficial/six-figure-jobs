// lib/analytics/aiCrawlerHits.ts
//
// How often AI assistants read our pages (owner's request, 2026-12-05). GA4 sees the people an assistant sends (referrer
// chatgpt.com, perplexity.ai ...), but not the assistant itself fetching a page: that runs no JavaScript. Without it we
// cannot tell "ChatGPT never opens our pages" from "it opens them and nobody clicks through". So the proxy counts each
// page load by a known AI crawler, per day, crawler and path, and scripts/auditAiCrawlers.ts (workflow `database audit`)
// reports it. remjobs.works's founder found his ChatGPT traffic this way (X article, 2026-12-03).
//
// What is stored: day, crawler name, path (no query string) and counts. Nothing about people: these are crawlers'
// requests, identified by the User-Agent they send (which anyone can copy, so the counts are an upper bound).
// Counts are kept in memory and written in batches (one statement per flush, at most once a minute or every
// MAX_PENDING paths), off the request's path; a restart loses at most the unflushed minute. Never throws: a missing
// table (before the migration is applied) costs nothing but the counts.

import { Prisma } from '@prisma/client'

import { prisma } from '../prisma'

/**
 * AI crawlers by the name in their User-Agent, most specific first. "user" bots fetch a page because a person asked a
 * question just now; "search" bots build the assistant's search index; "training" bots collect pages for future models.
 */
export const AI_CRAWLERS = [
  { name: 'ChatGPT-User', kind: 'user', pattern: /chatgpt-user/i },
  { name: 'OAI-SearchBot', kind: 'search', pattern: /oai-searchbot/i },
  { name: 'GPTBot', kind: 'training', pattern: /gptbot/i },
  { name: 'Claude-User', kind: 'user', pattern: /claude-user/i },
  { name: 'Claude-SearchBot', kind: 'search', pattern: /claude-searchbot/i },
  { name: 'ClaudeBot', kind: 'training', pattern: /claudebot/i },
  { name: 'Perplexity-User', kind: 'user', pattern: /perplexity-user/i },
  { name: 'PerplexityBot', kind: 'search', pattern: /perplexitybot/i },
  { name: 'MistralAI-User', kind: 'user', pattern: /mistralai-user/i },
  { name: 'DuckAssistBot', kind: 'search', pattern: /duckassistbot/i },
] as const

export type AiCrawlerName = (typeof AI_CRAWLERS)[number]['name']

/** Pure: the AI crawler a User-Agent names, or null for anything else (browsers, Googlebot, Bingbot ...). */
export function detectAiCrawler(userAgent: string | null | undefined): AiCrawlerName | null {
  if (!userAgent) return null
  for (const c of AI_CRAWLERS) if (c.pattern.test(userAgent)) return c.name
  return null
}

const MAX_PATH_LENGTH = 300

/** Pure: the path as stored, without query string or trailing slash, cut to MAX_PATH_LENGTH characters. */
export function normalizeCrawlerPath(pathname: string): string {
  const path = pathname.split('?')[0].replace(/\/+$/, '') || '/'
  return path.slice(0, MAX_PATH_LENGTH)
}

/**
 * Pure: whether a path is an image, not a page: a generated social preview image (`/job/x/opengraph-image`,
 * `twitter-image`) or a company logo (`/logo/name/<company>`, `/logo/domain/<domain>`). Crawlers fetch them with the
 * page; counting them would inflate the page reads (seen 2026-12-05: previews in PerplexityBot's, 108 logos in all).
 */
export function isImagePath(path: string): boolean {
  return /\/(?:opengraph|twitter)-image(?:-[0-9a-f]{4,})?$/.test(path) || path.startsWith('/logo/')
}

/** Pure: the UTC day (YYYY-MM-DD) a moment falls on. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10)
}

type Pending = { day: string; bot: AiCrawlerName; path: string; hits: number; goneHits: number }

const MAX_PENDING = 500
const FLUSH_DELAY_MS = 60_000
const pending = new Map<string, Pending>()
let timer: ReturnType<typeof setTimeout> | null = null
let warned = false

/**
 * Counts one page load by an AI crawler (`gone`: the page answered 410, a closed job). Does nothing for any other
 * User-Agent, for requests other than GET/HEAD, for images (previews, logos), and under Jest (NODE_ENV=test).
 */
export function recordAiCrawlerHit(args: {
  userAgent: string | null | undefined
  method: string
  pathname: string
  gone?: boolean
  at?: Date
}): void {
  if (process.env.NODE_ENV === 'test') return
  if (args.method !== 'GET' && args.method !== 'HEAD') return
  const bot = detectAiCrawler(args.userAgent)
  if (!bot) return
  const day = utcDay(args.at ?? new Date())
  const path = normalizeCrawlerPath(args.pathname)
  if (isImagePath(path)) return
  const key = `${day}\u0000${bot}\u0000${path}`
  const row = pending.get(key) ?? { day, bot, path, hits: 0, goneHits: 0 }
  row.hits += 1
  if (args.gone) row.goneHits += 1
  pending.set(key, row)

  if (pending.size >= MAX_PENDING) {
    void flushAiCrawlerHits()
  } else if (!timer) {
    timer = setTimeout(() => void flushAiCrawlerHits(), FLUSH_DELAY_MS)
    timer.unref?.()
  }
}

/** Writes every pending count in one statement (adds to the day's row when it exists). Never throws. */
export async function flushAiCrawlerHits(): Promise<void> {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (pending.size === 0) return
  const rows = [...pending.values()]
  pending.clear()
  try {
    await prisma.$executeRaw`
      INSERT INTO "AiCrawlerHit" ("day", "bot", "path", "hits", "goneHits")
      VALUES ${Prisma.join(rows.map((r) => Prisma.sql`(${r.day}::date, ${r.bot}, ${r.path}, ${r.hits}, ${r.goneHits})`))}
      ON CONFLICT ("day", "bot", "path") DO UPDATE SET
        "hits" = "AiCrawlerHit"."hits" + EXCLUDED."hits",
        "goneHits" = "AiCrawlerHit"."goneHits" + EXCLUDED."goneHits",
        "lastAt" = now()`
  } catch (error) {
    if (!warned) console.warn('[ai-crawler] counts not recorded:', (error as Error)?.message ?? error)
    warned = true
  }
}
