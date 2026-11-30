-- Job.degreeRequired: true when the description asks for a degree without accepting equivalent experience. It replaces
-- loadDegreeRequiredJobIds(), which regex-scanned every live description about once an hour per container (39 s on
-- 2026-11-30, holding a pool connection) so /jobs/no-degree could leave those ids out. A trigger recomputes the column on
-- INSERT and whenever descriptionHtml changes, so a new job is classified when it is stored. The app never writes it.
--
-- The two patterns must equal phrasesRegex(DEGREE_PHRASES) and phrasesRegex(DEGREE_OPTIONAL_PHRASES) in
-- lib/jobs/degreeRequirement.ts (__tests__/jobs/degreeRequirement.test.ts checks this file against them). Same rule as the
-- scan: case-insensitive (~*), every phrase taken literally; no description means no degree asked for.
--
-- Locks: ADD COLUMN with a constant default is instant. The backfill reads every description (about a minute) and holds
-- row locks on the rows it marks until it commits; reads are not blocked.

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "degreeRequired" BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION "job_degree_required"(description TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(
    description ~* 'bachelor|master''s degree|master’s degree|masters degree|ph\.d|phd|doctorate|degree in |degree from|university degree|college degree|4-year degree|four-year degree|undergraduate degree|graduate degree|advanced degree|bs/ms|bs/ba|ba/bs|b\.s\. in|b\.a\. in|bs degree|ba degree|ms/phd|m\.s\. in|doctor of|dvm|vmd|juris doctor|j\.d\.|m\.d\.|pharmd|pharm\.d|medical degree|law degree| bs in |>bs in | ba in |>ba in | ms in |>ms in | bs or ms|>bs or ms'
    AND NOT description ~* 'degree or equivalent|degree, or equivalent|field or equivalent|field, or equivalent|ph\.d\. or equivalent|phd or equivalent|or equivalent education|or equivalent training|equivalent experience|equivalent practical|equivalent work experience|equivalent professional experience|equivalent combination|in lieu of a degree|in lieu of degree|degree or relevant experience|degree or related experience|or related experience|or relevant experience|no degree required|degree not required|degree is not required|without a degree|regardless of degree',
    false)
$$;

CREATE OR REPLACE FUNCTION "job_set_degree_required"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."degreeRequired" := "job_degree_required"(NEW."descriptionHtml");
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Job_degree_required"
BEFORE INSERT OR UPDATE OF "descriptionHtml" ON "Job"
FOR EACH ROW EXECUTE FUNCTION "job_set_degree_required"();

-- Backfill: the column defaults to false, so only the rows that ask for a degree need writing.
UPDATE "Job" SET "degreeRequired" = true
WHERE "job_degree_required"("descriptionHtml");
