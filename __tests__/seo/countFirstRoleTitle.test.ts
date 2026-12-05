import {
  buildRoleTitle,
  COUNT_FIRST_TITLE_CONTROL_ROLES,
  COUNT_FIRST_TITLE_MIN_JOBS,
  COUNT_FIRST_TITLE_ROLES,
  TITLE_MAX,
} from '../../lib/seo/metaText'

beforeAll(() => {
  jest.useFakeTimers({ now: new Date('2026-12-05T12:00:00Z') })
})
afterAll(() => {
  jest.useRealTimers()
})

const label = (slug: string) => slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')
const titleOf = (role: string, total: number) => buildRoleTitle(role, label(role), total)

describe('count-first role titles (test group only)', () => {
  it('leads the test hubs with the live count', () => {
    expect(titleOf('machine-learning-engineer', 194)).toBe('194 Machine Learning Engineer Jobs Paying $100k+ [Dec 2026]')
    expect(titleOf('software-engineer', 1844)).toMatch(/^1,844 Software Engineer Jobs Paying \$100k\+ \[Dec 2026\]/)
  })

  it('keeps the usual title for control hubs and other roles', () => {
    for (const role of COUNT_FIRST_TITLE_CONTROL_ROLES) expect(titleOf(role, 500)).not.toMatch(/^\d/)
    expect(titleOf('product-manager', 500)).toMatch(/^Product Manager Jobs/)
  })

  it('keeps the usual title below the minimum count', () => {
    expect(titleOf('backend-engineer', COUNT_FIRST_TITLE_MIN_JOBS - 1)).toMatch(/^Backend Engineer Jobs/)
  })

  it('has no role in both groups, and every test title fits TITLE_MAX', () => {
    for (const role of COUNT_FIRST_TITLE_CONTROL_ROLES) expect(COUNT_FIRST_TITLE_ROLES.has(role)).toBe(false)
    for (const role of COUNT_FIRST_TITLE_ROLES) expect([...titleOf(role, 12345)].length).toBeLessThanOrEqual(TITLE_MAX)
  })
})
