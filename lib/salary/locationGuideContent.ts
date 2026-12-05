// lib/salary/locationGuideContent.ts
//
// The words on /salary/[role]/[country]/[city?], built only from a LocationSalaryGuide: nothing here states a figure the
// data does not support. The opening answer, the meta description and the FAQ (shown on the page AND emitted as
// FAQPage JSON-LD, so the two match). Every figure is from listings at or above the band (the local six-figure floor),
// so the text says it is the top of the market, not the average for the role. Pure, so it can be tested.

import { formatPay, levelLabel } from './roleGuideContent'
import { MIN_LOCATION_LISTINGS, type LocationSalaryGuide } from './locationGuide'
import { OBSERVATION_WINDOW_DAYS, describeAllPay, type AllPayFigures } from './payObservations'

/** allPay: the "all posted pay" figures (lib/salary/payObservations.ts), when there are enough postings. */
type Args = { roleName: string; place: string; bandLabel: string; guide: LocationSalaryGuide; allPay?: AllPayFigures | null }

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** "SEO Manager" -> "an SEO Manager", "Software Engineer" -> "a Software Engineer" (by sound of the first letter). */
export function withArticle(roleName: string): string {
  return /^(?:[AEIO]|U(?!X|S|ni)|(?:SEO|SRE|SVP|ML|MLOps|HR)\b)/i.test(roleName) ? `an ${roleName}` : `a ${roleName}`
}

/** The first thing the page says: the answer, then what it covers. */
export function buildLocationAnswer({ roleName, place, bandLabel, guide }: Args): string {
  const f = guide.figures
  const c = guide.currency
  if (!f) {
    return guide.count > 0
      ? `We have ${plural(guide.count, `live ${bandLabel} ${roleName} listing`)} in ${place} right now, fewer than the ${MIN_LOCATION_LISTINGS} a median needs, so this page shows the listings but no salary figures yet.`
      : `We have no live ${bandLabel} ${roleName} listings in ${place} right now, so this page shows no salary figures yet.`
  }
  return `${roleName} jobs in ${place} that pay ${bandLabel} list a median of ${formatPay(f.median, c)} a year; the middle half pay ${formatPay(f.p25, c)} to ${formatPay(f.p75, c)} (${plural(guide.count, 'live listing')}).`
}

/** The meta description: the answer first, then the caveat, within ~160 characters where the numbers allow. */
export function buildLocationMetaDescription(args: Args): string {
  const { roleName, place, bandLabel, guide } = args
  const f = guide.figures
  if (!f) return `${roleName} salary in ${place} from live ${bandLabel} job listings: pay ranges employers publish, and the open roles. Updated daily.`
  return `${roleName} salary in ${place}: ${formatPay(f.median, guide.currency)} median, ${formatPay(f.p25, guide.currency)}-${formatPay(f.p75, guide.currency)} middle half, from ${plural(guide.count, 'live listing')} paying ${bandLabel}. By level, city and company.`
}

export function buildLocationFaq(args: Args): Array<{ q: string; a: string }> {
  const { roleName, place, bandLabel, guide } = args
  const f = guide.figures
  const c = guide.currency
  const faq: Array<{ q: string; a: string }> = []

  faq.push({
    q: `How much does ${withArticle(roleName)} make in ${place}?`,
    a: f
      ? `In our ${bandLabel} listings for ${place}, ${withArticle(roleName)} is paid a median of ${formatPay(f.median, c)} a year, and the middle half of listings pay ${formatPay(f.p25, c)} to ${formatPay(f.p75, c)}. That is ${plural(guide.count, 'listing')}, each counted once at the midpoint of the pay range its employer published.`
      : buildLocationAnswer(args),
  })

  faq.push({
    q: `Is this the average ${roleName} salary in ${place}?`,
    a: args.allPay
      ? `The figures above are from the jobs we list, which pay ${bandLabel} or more: the top of the market. ${describeAllPay({ subject: `${roleName} postings`, place: `in ${place}`, bandLabel, figures: args.allPay, currency: c })} Only postings that state their pay are counted, so it is an estimate of the market, not of every salary.`
      : `No. We only list jobs that pay ${bandLabel} or more, so these figures describe the best-paid ${roleName} roles in ${place}, not the average across all of them, which is lower. Use them to see what the top of the market pays and which employers pay it.`,
  })

  if (f && guide.levels && guide.levels.length >= 2) {
    const top = guide.levels.reduce((a, b) => (b.median > a.median ? b : a))
    const bottom = guide.levels.reduce((a, b) => (b.median < a.median ? b : a))
    faq.push({
      q: `How does ${roleName} pay in ${place} change with experience?`,
      a: `${levelLabel(top.level)} roles have the highest median, ${formatPay(top.median, c)} (${plural(top.count, 'listing')}), against ${formatPay(bottom.median, c)} for ${levelLabel(bottom.level).toLowerCase()} roles (${plural(bottom.count, 'listing')}).`,
    })
  }

  if (guide.cities.length >= 2) {
    const [first, second] = [...guide.cities].sort((a, b) => b.median - a.median)
    faq.push({
      q: `Which city in ${place} pays ${roleName}s the most?`,
      a: `Among cities with at least 2 listings, ${first.name} has the highest median at ${formatPay(first.median, c)} (${plural(first.count, 'listing')}), then ${second.name} at ${formatPay(second.median, c)} (${plural(second.count, 'listing')}).`,
    })
  }

  faq.push({
    q: 'Where do these figures come from?',
    a: `From the pay ranges employers publish in live job listings tagged for ${place}, in ${c}, including remote and hybrid roles${args.allPay ? `; the average also counts the postings below ${bandLabel.replace(/\+/g, '')} seen in the last ${OBSERVATION_WINDOW_DAYS} days, which we do not list` : ''}. No surveys or estimates. Listings are refreshed daily and removed when they close.`,
  })

  return faq
}
