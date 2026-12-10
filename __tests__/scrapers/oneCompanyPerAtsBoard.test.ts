import { oneCompanyPerAtsBoard } from '../../lib/scrapers/oneCompanyPerAtsBoard'

// 267 ATS boards were held by more than one company record on 2026-12-10 (Clera and Clera Inc., Jerry and Jerry.ai, Veeva
// and Veeva Systems …). The scrape read each board once per record, at the same time, so a posting was stored under both
// records: 41 of the 99 jobs the Data Quality Guard expired for a shared apply link that morning.
describe('oneCompanyPerAtsBoard', () => {
  const company = (id: string, atsProvider: string, atsUrl: string | null, createdAt: string) => ({
    id,
    atsProvider,
    atsUrl,
    createdAt: new Date(createdAt),
  })

  it('keeps the oldest record of each board, in the original order', () => {
    const { kept, skipped } = oneCompanyPerAtsBoard([
      company('clera-inc', 'ashby', 'https://jobs.ashbyhq.com/clera', '2026-12-05'),
      company('acme', 'greenhouse', 'https://boards.greenhouse.io/acme', '2026-01-01'),
      company('clera', 'ashby', 'https://jobs.ashbyhq.com/Clera/', '2026-11-01'),
    ])
    expect(kept.map((c) => c.id)).toEqual(['acme', 'clera'])
    expect(skipped.map((c) => c.id)).toEqual(['clera-inc'])
  })

  it('keeps records of different providers or boards, and ones with no board link', () => {
    const { kept, skipped } = oneCompanyPerAtsBoard([
      company('a', 'ashby', 'https://jobs.ashbyhq.com/acme', '2026-01-01'),
      company('b', 'lever', 'https://jobs.ashbyhq.com/acme', '2026-01-02'),
      company('c', 'ashby', 'https://jobs.ashbyhq.com/acme-labs', '2026-01-03'),
      company('d', 'ashby', null, '2026-01-04'),
      company('e', 'ashby', null, '2026-01-05'),
    ])
    expect(kept.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(skipped).toEqual([])
  })
})
