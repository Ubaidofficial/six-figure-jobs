const create = jest.fn()
const sendMail = jest.fn()
jest.mock('@/lib/prisma', () => ({ prisma: { feedback: { create: (...a: unknown[]) => create(...a) } } }))
jest.mock('@/lib/alerts/service', () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }))

import { POST } from '@/app/api/advertise/route'

let ipCounter = 0
function post(body: unknown, ip = `198.51.100.${++ipCounter}`) {
  return POST(
    new Request('https://www.sixfigurejobs.net/api/advertise', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    }),
  )
}

const valid = { email: 'ads@acme.example', company: 'Acme', goal: 'sponsor', link: 'https://acme.example', start: '2026-12-15', duration: '2 weeks' }

beforeEach(() => {
  create.mockReset().mockResolvedValue({ id: 'f1' })
  sendMail.mockReset().mockResolvedValue(undefined)
  process.env.ALERTS_OWNER_EMAIL = 'owner@example.com'
  jest.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/advertise', () => {
  it('keeps the request for the admin Feedback page and emails the owner with Reply-To set to the advertiser', async () => {
    const res = await post(valid)
    expect(res.status).toBe(200)
    expect(create.mock.calls[0][0].data).toMatchObject({ type: 'advertise', status: 'new', url: '/post-a-job' })
    expect(create.mock.calls[0][0].data.message).toContain('Start: 2026-12-15')
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'owner@example.com', subject: 'Sponsored placement: Acme', headers: { 'Reply-To': 'ads@acme.example' } })
  })

  it('rejects a missing company or a bad email, naming the field', async () => {
    const noCompany = await post({ ...valid, company: ' ' })
    expect(noCompany.status).toBe(400)
    expect((await noCompany.json()).field).toBe('company')
    const badEmail = await post({ ...valid, email: 'not-an-email' })
    expect((await badEmail.json()).field).toBe('email')
    expect(create).not.toHaveBeenCalled()
  })

  it('quietly drops a bot that fills the hidden field', async () => {
    const res = await post({ ...valid, website: 'http://spam.example' })
    expect(res.status).toBe(200)
    expect(create).not.toHaveBeenCalled()
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('succeeds when only one of saving and emailing works, and fails only when both do', async () => {
    create.mockRejectedValueOnce(new Error('db down'))
    expect((await post(valid)).status).toBe(200)
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    expect((await post(valid)).status).toBe(200)
    create.mockRejectedValueOnce(new Error('db down'))
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    expect((await post(valid)).status).toBe(500)
  })

  it('limits one address to five requests an hour', async () => {
    const statuses = []
    for (let i = 0; i < 6; i++) statuses.push((await post(valid, '192.0.2.77')).status)
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429])
  })
})
