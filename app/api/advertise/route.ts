// app/api/advertise/route.ts
// POST: a booking request from the advertise page (/post-a-job). It replaces a mailto: link, which did nothing for
// visitors with no mail app set up. The request is kept as a Feedback row of type "advertise" (the admin Feedback page
// lists it) and, when ALERTS_OWNER_EMAIL is set, emailed to the owner with Reply-To set to the advertiser. It succeeds
// when either one worked, so a request is not lost because one of them failed.
import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'

import { sendMail } from '@/lib/alerts/service'
import { clientIp } from '@/lib/auth/signInRateLimit'
import { createRateLimiter } from '@/lib/jobs/jobReport'
import { prisma } from '@/lib/prisma'
import { ADVERTISE_DURATIONS, ADVERTISE_GOALS, type AdvertiseGoal } from '@/lib/sponsors/advertiseRequest'

export const dynamic = 'force-dynamic'

const limiter = createRateLimiter()
const LIMIT = { count: 5, windowMs: 60 * 60 * 1000 }

const text = (max: number) => z.string().trim().max(max)
const Body = z.object({
  name: text(100).optional().default(''),
  email: z.email().max(200),
  company: text(120).min(1),
  goal: z.enum(Object.keys(ADVERTISE_GOALS) as [AdvertiseGoal, ...AdvertiseGoal[]]),
  link: text(500).optional().default(''),
  start: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional().default(''),
  duration: z.union([z.literal(''), z.enum(ADVERTISE_DURATIONS)]).optional().default(''),
  message: text(3000).optional().default(''),
  /** A field people never see: a bot that fills it gets a quiet "ok" and nothing is kept. */
  website: z.string().optional(),
})

export async function POST(req: Request) {
  const ip = req.headers.get('cf-connecting-ip')?.trim() || clientIp(req.headers)
  const ipKey = createHash('sha256').update(`sfj-advertise:${ip}`).digest('hex').slice(0, 32)
  if (!limiter.allow(ipKey, LIMIT.count, LIMIT.windowMs)) {
    return NextResponse.json({ error: 'Too many requests. Please try again in an hour.' }, { status: 429 })
  }

  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? '')
    const error = field === 'email' ? 'Please enter a valid email address.' : field === 'company' ? 'Please enter your company.' : 'Please check the form and try again.'
    return NextResponse.json({ error, field }, { status: 400 })
  }
  const b = parsed.data
  if (b.website) return NextResponse.json({ ok: true })

  const goal = ADVERTISE_GOALS[b.goal]
  const lines = [
    `Request: ${goal}`,
    `Company: ${b.company}`,
    `Name: ${b.name || '-'}`,
    `Email: ${b.email}`,
    `Link: ${b.link || '-'}`,
    ...(b.goal === 'sponsor' ? [`Start: ${b.start || '-'}`, `Length: ${b.duration || '-'}`] : []),
    '',
    b.message || '(no message)',
  ]
  const message = lines.join('\n')

  const saved = await prisma.feedback
    .create({ data: { type: 'advertise', message, url: '/post-a-job', status: 'new' }, select: { id: true } })
    .then(() => true)
    .catch((err) => {
      console.error('[advertise] not saved:', err instanceof Error ? err.message.split('\n').pop() : err)
      return false
    })

  const to = process.env.ALERTS_OWNER_EMAIL?.trim()
  const emailed = to
    ? await sendMail({
        to,
        subject: `${goal}: ${b.company}`,
        text: message,
        html: `<pre style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">${escapeHtml(message)}</pre>`,
        headers: { 'Reply-To': b.email },
      })
        .then(() => true)
        .catch((err) => {
          console.error('[advertise] owner email failed:', err instanceof Error ? err.message.split('\n')[0] : err)
          return false
        })
    : false

  if (!saved && !emailed) {
    return NextResponse.json({ error: 'We could not send your request. Please email support@6figjobs.com.' }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
