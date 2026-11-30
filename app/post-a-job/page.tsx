import type { Metadata } from 'next'
import { ArrowRight } from 'lucide-react'

import strip from '@/components/sponsors/SponsorStrip.module.css'
import { loadPublicSiteStats } from '@/lib/jobs/publicStats'
import { loadSiteCounts } from '@/lib/jobs/siteCounts'
import { SITE_NAME, getSiteUrl } from '@/lib/seo/site'
import { SPONSOR_MIN_DAYS, SPONSOR_PRICE_PER_DAY_USD, SPONSOR_PRICE_TEXT } from '@/lib/sponsors/advertiseRequest'
import { SPONSOR_SLOT_COUNT, loadSponsorSlots, slotAvailability, type SlotAvailability } from '@/lib/sponsors/slots'

import { AdvertiseForm } from './AdvertiseForm'
import styles from './page.module.css'

const SITE_URL = getSiteUrl()
const CONTACT = 'support@6figjobs.com'

// The advertise page. Indexable and in the first sitemap wave since 2026-11-22 (owner's request: a business page a
// new site should have in search, like /about). It carries no hreflang. Linked from the header and footer.
export const metadata: Metadata = {
  title: `Advertise on ${SITE_NAME}`,
  description:
    'Sponsor the top of the job list where people compare $100k+ jobs. $1 a day, two clearly labelled slots, the dates you choose, visits tagged for your analytics.',
  alternates: { canonical: `${SITE_URL}/post-a-job` },
  robots: { index: true, follow: true },
}

// The live numbers and the open slots come from the database; kept for ten minutes.
export const revalidate = 600

type Stats = { jobs: number; companies: number; countries: number | null }

// The job and company counts are what the page needs; the country count is a slower query and is left out on its own
// when it fails, so one slow query never hides the whole strip.
async function loadStats(): Promise<Stats | null> {
  try {
    const [stats, counts] = await Promise.all([loadPublicSiteStats(), loadSiteCounts().catch(() => null)])
    return { jobs: stats.totalJobs, companies: stats.totalCompaniesHiring, countries: counts?.byCountry.length || null }
  } catch {
    return null
  }
}

const n = (value: number) => value.toLocaleString('en-US')
const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function availabilityText(a: SlotAvailability): string {
  if (a.open === a.total) return `${a.total} of ${a.total} slots open`
  if (a.open > 0) return `${a.open} of ${a.total} slots open`
  return a.nextOpen ? `Both slots booked · next opens ${day(a.nextOpen)}` : 'Both slots booked · ask for the next dates'
}

const SPEC: [string, string][] = [
  ['Where', 'Top of the home page and of /jobs, directly above the job list'],
  ['Slots', `${SPONSOR_SLOT_COUNT} at a time, side by side. Never more, never rotated out`],
  ['Your card', 'Name, logo and one line of up to 140 characters, linking to any https page you choose'],
  ['Labelling', 'Marked "Sponsored", link flagged rel="sponsored". It never changes the order of jobs'],
  ['Tracking', 'utm_source=6figjobs and utm_medium=sponsored added to your link, so visits show up in your analytics'],
  ['Dates', 'You choose the start and length. It ends on its last day by itself: nothing to cancel'],
  [
    'Price',
    `${SPONSOR_PRICE_TEXT} ($${SPONSOR_MIN_DAYS * SPONSOR_PRICE_PER_DAY_USD} a week, $${30 * SPONSOR_PRICE_PER_DAY_USD} for 30 days). Nothing is charged until we confirm your dates`,
  ],
]

const FAQ = [
  {
    q: 'Who can advertise?',
    a: 'Anything useful to people looking for $100k+ jobs: a company’s hiring page, a developer tool, a career service. We decline anything misleading or unrelated.',
  },
  {
    q: 'Can I post a job instead?',
    a: 'There is nothing to post. We list jobs from employers’ careers pages and applicant tracking systems automatically and free, when the posting publishes a salary at or above the six-figure floor for its currency. If yours are missing, choose “Get our jobs listed” in the form.',
  },
  {
    q: 'Does a sponsor get better placement for its jobs?',
    a: 'No. The sponsored card is separate from the listings. It does not add a job, move a job or change any ranking.',
  },
]

export default async function PostAJobPage() {
  const [stats, active] = await Promise.all([loadStats(), loadSponsorSlots()])
  const availability = slotAvailability(active)

  return (
    <main className={styles.page}>
      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>Advertise</p>
          <h1 className={styles.title}>
            Sponsor the top of the <span className={styles.accent}>$100k+</span> job list
          </h1>
          <p className={styles.lede}>
            Your card sits above {stats ? `${n(stats.jobs)} jobs` : 'the jobs'} on the home page and on /jobs, where people
            compare roles that publish a six-figure salary. Two slots, the dates you choose, ${SPONSOR_PRICE_PER_DAY_USD} a day.
          </p>
          <p className={styles.availability} data-open={availability.open > 0 || undefined}>
            <span className={styles.dot} aria-hidden="true" /> {availabilityText(availability)}
          </p>
          <div className={styles.actions}>
            <a className={styles.primary} href="#book">
              Check availability <ArrowRight aria-hidden="true" size={18} />
            </a>
            <a className={styles.textLink} href="#hiring">
              Hiring? Your jobs are listed free
            </a>
          </div>
        </div>

        <figure className={styles.preview} aria-label="Preview: how a sponsored card appears above the job list">
          <div className={strip.strip}>
            <p className={strip.label}>Sponsored</p>
            <div className={strip.card}>
              <span className={styles.previewLogo} aria-hidden="true">
                A
              </span>
              <span className={strip.text}>
                <span className={strip.name}>Acme Analytics</span>
                <span className={strip.blurb}>Hiring senior data engineers in Berlin and remote EU. €110k–€140k.</span>
              </span>
            </div>
          </div>
          <div className={styles.ghostJobs} aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className={styles.ghostJob}>
                <span className={styles.ghostLogo} />
                <span className={styles.ghostLines}>
                  <span />
                  <span />
                </span>
                <span className={styles.ghostPay} />
              </div>
            ))}
          </div>
          <figcaption className={styles.previewCaption}>How your card appears above the job list</figcaption>
        </figure>
      </section>

      {stats ? (
        <ul className={styles.stats} aria-label="The site today">
          <li>
            <span className={styles.statNumber}>{n(stats.jobs)}</span>
            <span className={styles.statLabel}>live jobs, each with a published $100k+ salary</span>
          </li>
          <li>
            <span className={styles.statNumber}>{n(stats.companies)}</span>
            <span className={styles.statLabel}>companies hiring now</span>
          </li>
          {stats.countries ? (
            <li>
              <span className={styles.statNumber}>{n(stats.countries)}</span>
              <span className={styles.statLabel}>countries</span>
            </li>
          ) : null}
        </ul>
      ) : null}

      <section id="how-it-works" className={styles.section} aria-labelledby="placement">
        <h2 id="placement" className={styles.h2}>
          The placement
        </h2>
        <dl className={styles.spec}>
          {SPEC.map(([term, detail]) => (
            <div key={term} className={styles.specRow}>
              <dt>{term}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section id="book" className={`${styles.section} ${styles.book}`} aria-labelledby="book-title">
        <div className={styles.bookIntro}>
          <h2 id="book-title" className={styles.h2}>
            Book a slot
          </h2>
          <p className={styles.bookText}>
            Tell us what to promote and when. We check the calendar and reply by email with open dates. {SPONSOR_PRICE_TEXT}.
          </p>
          <p className={styles.availability} data-open={availability.open > 0 || undefined}>
            <span className={styles.dot} aria-hidden="true" /> {availabilityText(availability)}
          </p>
          <p id="hiring" className={styles.hiring}>
            <strong>Hiring?</strong> You don&rsquo;t need to post or pay. Jobs that publish a six-figure salary are picked
            up from your careers page automatically. If yours are missing, pick &ldquo;Get our jobs listed&rdquo; and send
            the link.
          </p>
          <p className={styles.fine}>
            Prefer email? <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
          </p>
        </div>
        <AdvertiseForm />
      </section>

      <section className={styles.section} aria-labelledby="faq">
        <h2 id="faq" className={styles.h2}>
          Questions
        </h2>
        <div className={styles.faq}>
          {FAQ.map((item) => (
            <details key={item.q} className={styles.faqItem}>
              <summary className={styles.faqQ}>{item.q}</summary>
              <p className={styles.faqA}>{item.a}</p>
            </details>
          ))}
        </div>
      </section>
    </main>
  )
}
