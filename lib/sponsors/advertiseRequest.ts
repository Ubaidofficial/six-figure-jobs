// The choices on the advertise page's booking form, shared by the form (a client component) and /api/advertise.

export const ADVERTISE_GOALS = { sponsor: 'Sponsored placement', listing: 'Get our jobs listed', other: 'Something else' } as const
export type AdvertiseGoal = keyof typeof ADVERTISE_GOALS

export const ADVERTISE_DURATIONS = ['1 week', '2 weeks', '4 weeks', 'Not sure yet'] as const

// Launch price (owner's decision, 2026-11-30): $1 a day, 7 days at least. Set low for the current traffic (about 900
// sessions in 28 days, GA4); raise it here as traffic grows.
export const SPONSOR_PRICE_PER_DAY_USD = 1
export const SPONSOR_MIN_DAYS = 7
export const SPONSOR_PRICE_TEXT = `$${SPONSOR_PRICE_PER_DAY_USD} per day, ${SPONSOR_MIN_DAYS}-day minimum`

/** "$14" for "2 weeks"; null for "Not sure yet". */
export function sponsorPriceFor(duration: string): string | null {
  const weeks = /^(\d+) weeks?$/.exec(duration)
  return weeks ? `$${Number(weeks[1]) * 7 * SPONSOR_PRICE_PER_DAY_USD}` : null
}
