// lib/scrapers/oneCompanyPerAtsBoard.ts
//
// One ATS board can be held by several company records (267 boards on 2026-12-10: "Clera" and "Clera Inc.", "Jerry" and
// "Jerry.ai", "Veeva" and "Veeva Systems" …). The scrape read such a board once per record, the records side by side,
// so a posting was stored under each record and the self-heal expired the copies (41 of the 99 jobs the Data Quality
// Guard expired for a shared apply link on 2026-12-10). Each board is read once, for its oldest record; a posting's own
// row is found by (source, externalId) whatever record holds it, so the other records' jobs are still refreshed.

type AtsCompany = { atsProvider: string | null; atsUrl: string | null; createdAt: Date }

const boardKey = (c: AtsCompany) =>
  c.atsProvider && c.atsUrl ? `${c.atsProvider.toLowerCase()} ${c.atsUrl.trim().toLowerCase().replace(/\/+$/, '')}` : null

/** The companies to scrape (the oldest record of each board, in the given order) and the records left out. */
export function oneCompanyPerAtsBoard<T extends AtsCompany>(companies: T[]): { kept: T[]; skipped: T[] } {
  const oldest = new Map<string, T>()
  for (const c of companies) {
    const key = boardKey(c)
    if (!key) continue
    const seen = oldest.get(key)
    if (!seen || c.createdAt < seen.createdAt) oldest.set(key, c)
  }
  const kept: T[] = []
  const skipped: T[] = []
  for (const c of companies) {
    const key = boardKey(c)
    ;(!key || oldest.get(key) === c ? kept : skipped).push(c)
  }
  return { kept, skipped }
}
