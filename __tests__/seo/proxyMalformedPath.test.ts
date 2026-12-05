/**
 * @jest-environment node
 */
// A path whose percent-encoding is not valid UTF-8 ("%E2%82", half a character) made the production server answer 500
// on every route with a slug (found 2026-12-05 checking Search Console's "Server error (5xx)" row). It must be a 400.
jest.mock('../../lib/jobs/jobAvailabilityCheck', () => ({ checkJobAvailability: jest.fn(async () => null) }))

import { NextRequest } from 'next/server'

import { proxy } from '../../proxy'

const HOST = 'www.sixfigurejobs.net'
const get = (path: string) =>
  proxy(new NextRequest(`https://${HOST}${path}`, { headers: { host: HOST, 'user-agent': 'Mozilla/5.0 Chrome/131.0' } }))

describe('proxy: malformed percent-encoding', () => {
  beforeAll(() => {
    process.env.SITE_URL = `https://${HOST}`
  })

  it.each(['/company/%E2%82', '/job/abc%E2%82-j-1', '/blog/%E2%82', '/salary/software-engineer/%E2%82'])(
    'answers 400 for %s',
    async (path) => {
      expect((await get(path)).status).toBe(400)
    },
  )

  it('lets valid encoded and plain paths through', async () => {
    for (const path of ['/company/caf%C3%A9', '/company/nvidia', '/jobs/software-engineer']) {
      const res = await get(path)
      expect(res.status).not.toBe(400)
      expect(res.status).toBeLessThan(500)
    }
  })
})
