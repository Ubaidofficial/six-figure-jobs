// lib/jobs/locationOptions.ts
//
// The countries offered in the Location list of the homepage search and of /search: the target markets, then every other
// country that has jobs now. Each form had its own fixed list of nine countries, without Spain.
import { countryName } from '../location/country'
import { TARGET_COUNTRIES } from '../seo/regions'
import type { CountryCount } from './siteCounts'

export type LocationOption = { value: string; label: string }

export function countryOptions(byCountry: ReadonlyArray<CountryCount> = []): LocationOption[] {
  const targets = TARGET_COUNTRIES.map((c) => ({ value: c.code, label: c.label }))
  const known = new Set(targets.map((t) => t.value))
  const others = byCountry.flatMap(({ code, count }) => {
    const label = count > 0 && !known.has(code) ? countryName(code) : null
    return label ? [{ value: code, label }] : []
  })
  return [...targets, ...others.sort((a, b) => a.label.localeCompare(b.label))]
}
