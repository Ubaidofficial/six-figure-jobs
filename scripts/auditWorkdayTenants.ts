// scripts/auditWorkdayTenants.ts
//
// READ-ONLY. The Workday reader (lib/scrapers/ats/workday.ts) takes a board's tenant and site from its URL
// ("heinz.wd1.myworkdayjobs.com/KraftHeinz_Careers": tenant heinz, site KraftHeinz_Careers) and reads the careers page
// only when the job API turns them down, because that page is the request Workday answered 429 most often. A job's
// externalId is "<tenant>:<requisition id>", so if a careers page ever named another tenant than the URL's host, its
// jobs would get new ids and be stored twice. This counts stored Workday jobs whose externalId tenant differs from the
// host of the board's ATS URL (and of their own link, which may be a custom domain), and those whose link names another
// site than the company's ATS URL (the link is Workday's own externalUrl when it sends one, so a case difference there
// is not ours). Every statement is a
// SELECT in a READ ONLY transaction.
//
//   npx tsx scripts/auditWorkdayTenants.ts
import { prisma } from '../lib/prisma'

type Row = { kind: string; jobs: bigint; companies: bigint; example: string | null }

async function main() {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    return tx.$queryRaw<Row[]>`
      WITH w AS (
        SELECT j.id, j."companyId", j."externalId", j.url, c."atsUrl",
               split_part(j."externalId", ':', 1) AS id_tenant,
               lower(substring(j.url FROM '^https?://([^./]+)\\.')) AS host_label,
               substring(j.url FROM '^https?://[^/]+/([^/?#]+)') AS url_site,
               substring(c."atsUrl" FROM '^https?://[^/]+/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)') AS ats_site
        FROM "Job" j JOIN "Company" c ON c.id = j."companyId"
        WHERE j.source = 'ats:workday'
      )
      SELECT 'all Workday jobs' AS kind, count(*) AS jobs, count(DISTINCT "companyId") AS companies, NULL AS example FROM w
      UNION ALL
      SELECT 'ids with no tenant (older format, not compared below)', count(*), count(DISTINCT "companyId"), min("externalId")
             FROM w WHERE position(':' IN "externalId") = 0
      UNION ALL
      SELECT 'externalId tenant differs from link host (exact)', count(*), count(DISTINCT "companyId"),
             min("externalId" || ' <- ' || url) FROM w WHERE id_tenant <> host_label AND position(':' IN "externalId") > 0
      UNION ALL
      SELECT 'externalId tenant differs from link host (ignoring case)', count(*), count(DISTINCT "companyId"),
             min("externalId" || ' <- ' || url) FROM w WHERE lower(id_tenant) <> host_label AND position(':' IN "externalId") > 0
      UNION ALL
      SELECT 'externalId tenant differs from ATS URL host (the one this change uses)', count(*), count(DISTINCT "companyId"),
             min("externalId" || ' <- ' || "atsUrl") FROM w
             WHERE id_tenant <> lower(substring("atsUrl" FROM '^https?://([^./]+)\\.')) AND "atsUrl" NOT LIKE '%/wday/cxs/%'
               AND position(':' IN "externalId") > 0
      UNION ALL
      SELECT 'link site differs from ATS URL site', count(*), count(DISTINCT "companyId"),
             min(url || ' <- ' || "atsUrl") FROM w WHERE url_site <> ats_site AND "atsUrl" NOT LIKE '%/wday/cxs/%'
    `
  })
  console.log('Workday tenant and site: stored jobs against the URL each board is read from')
  for (const r of rows) {
    console.log(`  ${r.kind}: ${r.jobs} jobs, ${r.companies} companies${r.example ? ` (e.g. ${r.example})` : ''}`)
  }
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
