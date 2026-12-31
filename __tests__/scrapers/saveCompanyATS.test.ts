// CompanyATS holds one board per company (companySlug is unique). The board scrapers call saveCompanyATS for every job,
// with the job's own link: a Workday job link was saved as if it were the company's board, so each further job of the
// company looked like another board and failed with "Unique constraint failed on the fields: (`companySlug`)" (79 times in
// the 2026-12-28 daily scrape: CrowdStrike 13, Akamai 8, NVIDIA 7). This fake table enforces both unique fields.
type Row = { companySlug: string; atsUrl: string; companyName: string }
let rows: Row[] = []
const failures = jest.fn()
jest.mock('../../lib/prisma', () => ({
  prisma: {
    companyATS: {
      findUnique: async ({ where }: { where: Partial<Row> }) =>
        rows.find((r) => (where.companySlug ? r.companySlug === where.companySlug : r.atsUrl === where.atsUrl)) ?? null,
      upsert: async ({ where, update, create }: { where: { atsUrl: string }; update: Row; create: Row }) => {
        const row = rows.find((r) => r.atsUrl === where.atsUrl)
        const next = row ? { ...row, ...update } : create
        if (rows.some((r) => r !== row && r.companySlug === next.companySlug)) {
          failures()
          throw Object.assign(new Error('Unique constraint failed on the fields: (`companySlug`)'), { code: 'P2002', meta: { target: ['companySlug'] } })
        }
        if (row) Object.assign(row, next)
        else rows.push({ ...next })
      },
    },
  },
}))

import { saveCompanyATS } from '../../lib/scrapers/utils/saveCompanyATS'

const WORKDAY = 'https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers'

beforeEach(() => {
  rows = []
  failures.mockClear()
  jest.spyOn(console, 'log').mockImplementation(() => {})
})

describe('saveCompanyATS', () => {
  it("saves a Workday job link as the company's board, once for all its jobs", async () => {
    await saveCompanyATS('CrowdStrike', `${WORKDAY}/job/USA---Remote/Engineer_R1?source=builtin`, 'builtin')
    await saveCompanyATS('CrowdStrike', `${WORKDAY}/job/USA---Remote/Manager_R2`, 'builtin')
    expect(rows).toMatchObject([{ companySlug: 'crowdstrike', atsUrl: WORKDAY }])
    expect(failures).not.toHaveBeenCalled()
  })

  it('does not save a Workday link that names no career site', async () => {
    await saveCompanyATS('Acme', 'https://acme.wd1.myworkdayjobs.com/job/Remote/Engineer_R1', 'builtin')
    expect(rows).toEqual([])
  })

  it('keeps the board a company already has, without a failed write', async () => {
    rows = [{ companySlug: 'gitlab', companyName: 'GitLab', atsUrl: 'https://boards.greenhouse.io/gitlab' }]
    await saveCompanyATS('GitLab', 'https://job-boards.greenhouse.io/gitlab/jobs/1', 'builtin')
    expect(rows).toEqual([{ companySlug: 'gitlab', companyName: 'GitLab', atsUrl: 'https://boards.greenhouse.io/gitlab' }])
    expect(failures).not.toHaveBeenCalled()
  })

  it('still refreshes the same board and saves a new company', async () => {
    await saveCompanyATS('GitLab', 'https://boards.greenhouse.io/gitlab/jobs/1', 'builtin')
    await saveCompanyATS('GitLab', 'https://boards.greenhouse.io/gitlab/jobs/2', 'remoteok')
    await saveCompanyATS('Cohere', 'https://jobs.ashbyhq.com/cohere/abc', 'builtin')
    expect(rows).toMatchObject([{ atsUrl: 'https://boards.greenhouse.io/gitlab', discoveredBy: 'remoteok' }, { atsUrl: 'https://jobs.ashbyhq.com/cohere' }])
  })
})
