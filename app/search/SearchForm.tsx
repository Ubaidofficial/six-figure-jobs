// app/search/SearchForm.tsx
// The /search form. A plain GET form (same field names as before: q, location, remoteMode, minSalary, remoteRegion,
// seniority). The search box and button are always visible; the five selects sit in a <details> named "Filters",
// which works without JavaScript: closed on phones (it shows how many filters are active), always open on desktop
// (see SearchForm.module.css). Closed or not, the fields are still submitted with the form. Location and remote region are
// selects; work arrangement, minimum salary and seniority are pills (FilterPills), as on the homepage.

import Link from '@/components/ui/Link'

import { FilterPills } from '@/components/filters/FilterPills'
import { salaryFilterCurrency, salaryFilterLabel } from '@/lib/jobs/salaryFilter'

import styles from './SearchForm.module.css'

type Option = { value: string; label: string }

// Before the countries. "global" is a remote region: the page moves it to `remoteRegion` (normalizeSearchParams).
const ANYWHERE: Option[] = [
  { value: '', label: 'All locations' },
  { value: 'global', label: 'Anywhere in the world (remote)' },
  { value: 'remote', label: 'Remote only' },
]

const WORK: Option[] = [
  { value: '', label: 'Any' },
  { value: 'remote', label: 'Remote' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'onsite', label: 'On-site' },
]

// The first choice is the site's $100k+ floor, which is not a filter; the others compare in the selected location's
// currency, labelled the way the listing sidebar labels them (lib/jobs/salaryFilter.ts).
const SALARY_STEPS = [200_000, 300_000, 400_000]
function salaryOptions(location: string): Option[] {
  const currency = salaryFilterCurrency(location)
  return [{ value: '100000', label: 'Any ($100k+)' }, ...SALARY_STEPS.map((step) => ({ value: String(step), label: salaryFilterLabel(step, currency) }))]
}

const REGIONS: Option[] = [
  { value: '', label: 'Any' },
  { value: 'us-only', label: 'US only' },
  { value: 'canada', label: 'Canada' },
  { value: 'emea', label: 'EMEA' },
  { value: 'apac', label: 'APAC' },
  { value: 'uk-ireland', label: 'UK & Ireland' },
]

const SENIORITY: Option[] = [
  { value: '', label: 'Any' },
  // The levels jobs carry (Job.experienceLevel, read from the title); "entry" and "mid" are never stored, so they
  // matched nothing.
  { value: 'senior', label: 'Senior' },
  { value: 'staff', label: 'Staff' },
  { value: 'principal', label: 'Principal' },
  { value: 'lead', label: 'Lead' },
  { value: 'director', label: 'Director' },
  { value: 'vp', label: 'VP' },
]

function Select({
  id,
  label,
  options,
  value,
}: {
  id: string
  label: string
  options: Option[]
  value: string | number
}) {
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <div className={styles.selectWrap}>
        <select id={id} name={id} defaultValue={value} className={styles.select}>
          {options.map((o) => (
            <option key={o.value || 'any'} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}

export function SearchForm({
  countries,
  q,
  hasRole,
  location,
  remoteMode,
  minSalary,
  remoteRegion,
  seniority,
}: {
  countries: Option[]
  q: string
  hasRole: boolean
  location: string
  remoteMode: string
  minSalary: number
  remoteRegion: string
  seniority: string
}) {
  // Shown in the Location list only, so that picking a country there replaces it.
  const worldwide = remoteRegion === 'global'
  // The filters that are set to something other than their "any" choice, as the selects below show them.
  const activeCount = [location, remoteMode, remoteRegion, seniority].filter(Boolean).length + (minSalary > 100000 ? 1 : 0)

  return (
    <form action="/search" method="GET" className={styles.form}>
      <div className={styles.searchRow}>
        <div className={styles.queryField}>
          <label htmlFor="q" className={styles.label}>
            Find your next six-figure job
          </label>
          <input
            type="text"
            id="q"
            name="q"
            defaultValue={q}
            placeholder="Role, company, or skill…"
            className={styles.input}
          />
        </div>
        <button type="submit" className={styles.submit}>
          Find $100k+ roles
        </button>
      </div>

      <details className={styles.filters}>
        <summary className={styles.summary}>
          <span className={styles.summaryTitle}>Filters</span>
          <span className={activeCount > 0 ? styles.summaryCount : styles.summaryHint}>
            {activeCount > 0 ? `${activeCount} active` : 'location, work type, salary'}
          </span>
        </summary>
        {/* Long lists stay native selects; short ones are pills, as on the homepage and the listing sidebar. */}
        <div className={styles.panel}>
          <div className={styles.selects}>
            <Select id="location" label="Location" options={[...ANYWHERE, ...countries]} value={location || (worldwide ? 'global' : '')} />
            <Select id="remoteRegion" label="Remote region" options={REGIONS} value={worldwide ? '' : remoteRegion} />
          </div>
          <div className={styles.pillGroups}>
            <FilterPills legend="Work arrangement" name="remoteMode" options={WORK} defaultValue={remoteMode} />
            <FilterPills legend="Minimum salary" name="minSalary" options={salaryOptions(location)} defaultValue={String(minSalary)} />
            <FilterPills legend="Seniority" name="seniority" options={SENIORITY} defaultValue={seniority} />
          </div>
        </div>
      </details>

      {(q || hasRole || activeCount > 0) && (
        <Link href="/search" className={styles.clear}>
          Clear filters
        </Link>
      )}
    </form>
  )
}
