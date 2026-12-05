-- PayObservation: the stated yearly pay of postings below the published floor, kept (never listed) so the salary pages
-- can describe every posting with stated pay (lib/salary/payObservations.ts). A new, empty table: no lock on "Job" and
-- no backfill; it fills as scrapes run.

-- CreateTable
CREATE TABLE "PayObservation" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "companyId" TEXT,
    "title" TEXT NOT NULL,
    "roleSlug" TEXT,
    "countryCode" TEXT,
    "citySlug" TEXT,
    "currency" TEXT NOT NULL,
    "minAnnual" BIGINT NOT NULL,
    "maxAnnual" BIGINT,
    "experienceLevel" TEXT,
    "firstSeenAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayObservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayObservation_source_externalId_key" ON "PayObservation"("source", "externalId");

-- CreateIndex
CREATE INDEX "PayObservation_countryCode_currency_lastSeenAt_idx" ON "PayObservation"("countryCode", "currency", "lastSeenAt");
