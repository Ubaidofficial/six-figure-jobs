-- Hash index for the ingest's apply-link lookup across companies (findExistingJob in lib/ingest/index.ts; quality finding
-- duplicate_apply_url, 2026-12-08). A hash index has no length limit on long links and serves the equality lookup.
-- CONCURRENTLY keeps the Job table writable while it builds; it cannot run inside a transaction, so it is the only
-- statement in this file. If it fails, it leaves an INVALID index named Job_applyUrl_idx: drop it before running again.
CREATE INDEX CONCURRENTLY "Job_applyUrl_idx" ON "Job" USING HASH ("applyUrl");
