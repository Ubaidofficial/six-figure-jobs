'use client'

// The booking form on the advertise page. Posts to /api/advertise; on success the form is replaced by a confirmation.
import { useState, type FormEvent } from 'react'

import { ADVERTISE_DURATIONS, ADVERTISE_GOALS, sponsorPriceFor, type AdvertiseGoal } from '@/lib/sponsors/advertiseRequest'

import styles from './page.module.css'

type State = { status: 'idle' | 'sending' } | { status: 'sent'; email: string } | { status: 'error'; error: string; field?: string }

export function AdvertiseForm() {
  const [goal, setGoal] = useState<AdvertiseGoal>('sponsor')
  const [state, setState] = useState<State>({ status: 'idle' })

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>
    setState({ status: 'sending' })
    try {
      const res = await fetch('/api/advertise', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, goal }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string; field?: string }
      if (res.ok) return setState({ status: 'sent', email: data.email })
      setState({ status: 'error', error: body.error ?? 'Something went wrong. Please try again.', field: body.field })
    } catch {
      setState({ status: 'error', error: 'Could not reach the server. Check your connection and try again.' })
    }
  }

  if (state.status === 'sent') {
    return (
      <div className={styles.sent} role="status">
        <p className={styles.sentTitle}>Request received</p>
        <p className={styles.sentText}>
          We&rsquo;ll reply to <strong>{state.email}</strong>
          {goal === 'sponsor' ? ' with open dates and how to pay. Nothing is booked until you confirm.' : '.'}
        </p>
      </div>
    )
  }

  const invalid = (field: string) => state.status === 'error' && state.field === field

  return (
    <form className={styles.form} onSubmit={submit}>
      <fieldset className={styles.goals}>
        <legend className={styles.label}>What do you need?</legend>
        {(Object.entries(ADVERTISE_GOALS) as [AdvertiseGoal, string][]).map(([value, label]) => (
          <label key={value} className={styles.goal} data-active={goal === value || undefined}>
            <input type="radio" name="goalChoice" value={value} checked={goal === value} onChange={() => setGoal(value)} />
            {label}
          </label>
        ))}
      </fieldset>

      <div className={styles.row}>
        <label className={styles.field}>
          <span className={styles.label}>Work email</span>
          <input name="email" type="email" required autoComplete="email" aria-invalid={invalid('email') || undefined} placeholder="you@company.com" />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Company</span>
          <input name="company" required autoComplete="organization" aria-invalid={invalid('company') || undefined} placeholder="Acme Inc." />
        </label>
      </div>

      <div className={styles.row}>
        <label className={styles.field}>
          <span className={styles.label}>
            Your name <span className={styles.optional}>optional</span>
          </span>
          <input name="name" autoComplete="name" />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>
            {goal === 'listing' ? 'Careers page' : 'Link to promote'} <span className={styles.optional}>optional</span>
          </span>
          <input name="link" type="url" inputMode="url" placeholder="https://" />
        </label>
      </div>

      {goal === 'sponsor' ? (
        <div className={styles.row}>
          <label className={styles.field}>
            <span className={styles.label}>
              Start date <span className={styles.optional}>optional</span>
            </span>
            <input name="start" type="date" />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>How long</span>
            <select name="duration" defaultValue="2 weeks">
              {ADVERTISE_DURATIONS.map((d) => (
                <option key={d} value={d}>
                  {sponsorPriceFor(d) ? `${d} · ${sponsorPriceFor(d)}` : d}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      <label className={styles.field}>
        <span className={styles.label}>
          Anything else <span className={styles.optional}>optional</span>
        </span>
        <textarea name="message" rows={3} maxLength={3000} />
      </label>

      {/* Hidden from people; bots that fill every field fill this one too. */}
      <input className={styles.trap} name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />

      {state.status === 'error' ? (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      ) : null}

      <button className={styles.primary} type="submit" disabled={state.status === 'sending'}>
        {state.status === 'sending' ? 'Sending…' : goal === 'sponsor' ? 'Check availability' : 'Send request'}
      </button>
      <p className={styles.fine}>Free to ask. We reply by email, and nothing is booked or charged until you agree.</p>
    </form>
  )
}
