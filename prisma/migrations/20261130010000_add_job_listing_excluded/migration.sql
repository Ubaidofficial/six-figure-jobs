-- Job.listingExcluded: true when title, type or employmentType carries a token listings never show. It replaces the
-- ~20 NOT ILIKE checks buildGlobalExclusionsWhere() ran on every candidate row, which no index could serve (the listing
-- COUNT was 58% of slow-query time on 2026-11-29). The database keeps the column correct for every write path: a trigger
-- recomputes it on INSERT and whenever title, type or employmentType change. The app never writes it.
--
-- The token lists must equal EXCLUDED_TITLE_TOKENS and EXCLUDED_EMPLOYMENT_TOKENS in lib/jobs/queryJobs.ts
-- (__tests__/jobs/listingExcluded.test.ts checks this file against them). Same meaning as the old Prisma filter: a
-- case-insensitive "contains" on title, and on type / employmentType only when they are not NULL.
--
-- Locks: ADD COLUMN with a constant default is instant; the backfill updates only the rows that are excluded; CREATE INDEX
-- blocks writes to "Job" (not reads) while it builds, a few seconds at ~140k rows.

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "listingExcluded" BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION "job_listing_excluded"(title TEXT, job_type TEXT, employment_type TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    COALESCE(title ILIKE ANY (ARRAY[
      '%intern%', '%internship%', '%junior%', '% jr%', '%jr.%', '%entry%', '%entry level%', '%graduate%',
      '%new grad%', '%new-gr%', '%(new grad%', '%new graduate%', '%phd graduate%'
    ]), false)
    OR COALESCE(job_type ILIKE ANY (ARRAY['%part-time%', '%part time%', '%contract%', '%temporary%']), false)
    OR COALESCE(employment_type ILIKE ANY (ARRAY['%part-time%', '%part time%', '%contract%', '%temporary%']), false)
$$;

CREATE OR REPLACE FUNCTION "job_set_listing_excluded"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."listingExcluded" := "job_listing_excluded"(NEW."title", NEW."type", NEW."employmentType");
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Job_listing_excluded"
BEFORE INSERT OR UPDATE OF "title", "type", "employmentType" ON "Job"
FOR EACH ROW EXECUTE FUNCTION "job_set_listing_excluded"();

-- Backfill: the column defaults to false, so only the excluded rows need writing.
UPDATE "Job" SET "listingExcluded" = true
WHERE "job_listing_excluded"("title", "type", "employmentType");

-- CreateIndex
CREATE INDEX "Job_listing_gate_postedAt_idx" ON "Job"("isExpired", "salaryValidated", "listingExcluded", "postedAt" DESC, "id");
