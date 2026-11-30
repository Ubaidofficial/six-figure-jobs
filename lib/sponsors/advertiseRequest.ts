// The choices on the advertise page's booking form, shared by the form (a client component) and /api/advertise.

export const ADVERTISE_GOALS = { sponsor: 'Sponsored placement', listing: 'Get our jobs listed', other: 'Something else' } as const
export type AdvertiseGoal = keyof typeof ADVERTISE_GOALS

export const ADVERTISE_DURATIONS = ['1 week', '2 weeks', '4 weeks', 'Not sure yet'] as const
