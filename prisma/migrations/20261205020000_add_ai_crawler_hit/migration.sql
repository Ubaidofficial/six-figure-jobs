-- AiCrawlerHit: page loads by AI crawlers (ChatGPT-User, OAI-SearchBot, PerplexityBot ...) per day, crawler and path,
-- counted by proxy.ts (lib/analytics/aiCrawlerHits.ts) and reported by scripts/auditAiCrawlers.ts. A new, empty table:
-- no lock on "Job" and no backfill.

-- CreateTable
CREATE TABLE "AiCrawlerHit" (
    "day" DATE NOT NULL,
    "bot" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "goneHits" INTEGER NOT NULL DEFAULT 0,
    "firstAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiCrawlerHit_pkey" PRIMARY KEY ("day","bot","path")
);
