// Job titles as a person would write them: without "---" separator chains, the job's own city repeated, or pay typed
// into the title (owner's choice, 2026-11-24: "clean titles like Attorney---…---$120k-$180k"). Live examples: freehire
// passes LinkedIn postings by Jobot through as "Attorney---Commercial Real Estate---Charlotte---$120k-$180k"; others
// end "(150K-200K)" or "Los Angeles 160K". The title shows on the job page (H1, <title>) and in its JobPosting, so this
// is an SEO change: it is precise rather than thorough, and a title it cannot make better is returned as it was.

// A pay amount: "$120k", "£100k", "€90,000", "120K", "$1.2M"; with an optional range and "+" / "/yr". (Pounds and euros
// since the 2026-11-24 dry run: "AI Engineer South London Hybrid £100-150k" lost only "-150k".)
// One leading digit only with thousands groups after it: "$1,300,000" (2026-12-15 database audit, odd_title); "$5K" stays out.
const AMOUNT = String.raw`[$£€]?(?:\d(?:[.,]\d{3})+|\d{2,3}(?:[.,]\d{3})*)(?:\.\d+)?\s?[kKmM]?`
// "to $120k" and "from $150k" are pay too (the 2026-11-24 dry run left "Audit Senior ... - Public - to").
// Hourly pay is pay too: "Up to $120/hr", "$85-$95 an hour" (2026-11-29 quality snapshot, odd_title).
// "Starting $275,000", "Starting at $120K" (2026-12-05 quality snapshot, odd_title).
// "$250k-$350k (BASE)", "Up to $155k!" (2026-12-11 quality snapshot, odd_title). OTE stays out: pay "with OTE" is left
// alone (2026-12-07), as the pay readers never take OTE.
// "Up to $130,000 annually", "$400k - $500k salary", "$400K–$500K+ Potential", "$150,000-$300,000 CAD", "Upto $400,000"
// (2026-12-14 database audit, odd_title).
// "Salary - $160,000", "Salary: $120k" (2026-12-26 database audit, odd_title).
// A plus with nothing after it: "$280K–$320K Base +" (2026-12-31 database audit, odd_title).
const PAY = String.raw`(?:salary\s*[:\-–]?\s*)?(?:(?:up\s*)?to\s+|from\s+|starting(?:\s+at)?\s+)?${AMOUNT}(?:\s?(?:-|–|to)\s?${AMOUNT})?\+?(?:\s?(?:\/\s?(?:yr|year|hr|hour)|per (?:year|hour)|an? (?:year|hour|hr)|\(?(?:base|DOE)\)?|annually|salary|potential|USD|CAD|EUR|GBP)(?:\s?\+)?)?!?`
// What may follow the pay itself: "+ equity", "+ Competitive equity", "plus Bonus", "base plus bonus and equity"
// (2026-12-07 quality snapshot, odd_title). Only at the very end of what it is tried on: the first version took everything
// after it ("£90k–£100k + Uncapped Commission – UK (Remote)" became "Sales Director"). "+ Productivity Incentives"
// (2026-12-10 quality snapshot, odd_title).
// "+ Bonuses" (2026-12-14 database audit, odd_title).
const EXTRA = String.raw`(?:equity|bonus(?:es)?|benefits|commission|incentives?)`
// A percentage before it too: "£100k-200k Base + 1-2% Equity", "$180k + 0.5% equity" (2026-12-29 database audit, odd_title).
const PAY_EXTRAS = new RegExp(String.raw`\s*(?:\+|\bplus\b)\s*(?:(?:[A-Za-z]+|[\d.]+(?:\s*[-–]\s*[\d.]+)?%)\s+){0,2}${EXTRA}\b(?:\s*(?:and|&|\+)\s*${EXTRA})?\s*!?\s*$`, 'i')
/** A whole segment that is only pay. A bare number needs a "$" or a "k" to count ("2025652" is a requisition id). */
const PAY_ONLY = new RegExp(String.raw`^${PAY}$`, 'i')
const HAS_PAY_MARK = /[$£€]|\d\s?[kKmM]\b/

function isPay(segment: string): boolean {
  const s = segment.trim()
  return PAY_ONLY.test(s) && HAS_PAY_MARK.test(s)
}

/** The places a location string names, lower case ("Charlotte, NC" -> charlotte, nc). */
function placeNames(location: string | null | undefined): Set<string> {
  return new Set(
    (location ?? '')
      .split(/[,;/|]/)
      .map((p) => p.trim().toLowerCase())
      .filter((p) => p.length >= 2),
  )
}

export function cleanJobTitle(title: string, opts: { location?: string | null } = {}): string {
  const original = title
  let t = title.replace(/\s+/g, ' ').trim()

  // 1. "A---B---City---$pay": keep the parts that are neither pay nor the job's own place, joined with " - ".
  // "A--B--City--$pay" too (two dashes, no spaces; 2026-12-29 database audit), but only when one of its parts is pay, so a
  // "--" title with no pay is left as written and " -- " in prose is never a chain.
  const doubleChain = /\S--\S/.test(t) && !/-{3,}/.test(t) && t.split(/(?<=\S)--(?=\S)/).some((p) => isPay(p))
  if (/-{3,}/.test(t) || doubleChain) {
    const places = placeNames(opts.location)
    const parts = t
      .split(doubleChain ? /(?<=\S)--(?=\S)/ : /\s*-{3,}\s*/)
      .map((p) => p.trim())
      .filter((p) => p && !isPay(p) && !places.has(p.toLowerCase()))
    if (parts.length > 0) t = parts.join(' - ')
  }

  // 2. Pay in brackets: "Staff Engineer - Payments (150K-200K)", "[$180k + equity]".
  t = t.replace(/\s*[([]\s*([^()[\]]*)\s*[)\]]/g, (whole, inner: string) => {
    const core = inner.replace(/\s*\+\s*(?:[A-Za-z]+\s+){0,2}(?:equity|bonus|benefits|commission)\b.*$/i, '').trim()
    if (isPay(core)) return ''
    // Pay as one comma-separated part: "(Remote, Full-time, $200k–$300k/yr)" -> "(Remote, Full-time)" (2026-11-30 quality
    // snapshot). Split on ", " only, so "$140,000" stays one amount.
    // " | " separates too: "(Remote | $400K–$800K/year)" -> "(Remote)" (2026-12-26 database audit). Each kept part keeps
    // the separator that came before it.
    const pieces = inner.split(/(\s*,\s+|\s+\|\s+)/)
    const items = pieces.filter((_, i) => i % 2 === 0)
    const keptIdx = items.flatMap((p, i) => (isPay(p) ? [] : [i]))
    if (keptIdx.length === 0 || keptIdx.length === items.length) return whole
    return whole.replace(inner, keptIdx.map((idx, k) => (k === 0 ? '' : pieces[idx * 2 - 1]) + items[idx]).join(''))
  })

  // 2b. Pay as a whole middle part: "Corporate Senior Associate - $225K-$275K - New York, Remote" (2026-12-01 quality
  // snapshot, odd_title). Only a part that is nothing but pay, never the first, and never one after a "bonus" part.
  // A range written across the separator ("London - £100K - £130K - On-site") is one part: never half of it.
  const segs = t.split(/(\s+[-–|]\s+)/)
  const amount = /^[$£€]?\d/
  for (let i = 2; i < segs.length - 1; i += 2) {
    if (/\bbonus\s*$/i.test(segs[i - 2])) continue
    if (i + 2 < segs.length - 1 && isPay(segs[i] + segs[i + 1] + segs[i + 2])) {
      segs.splice(i - 1, 4, '', '', '', '')
      i += 2
    } else if (
      isPay(segs[i].replace(PAY_EXTRAS, '')) &&
      // The next part may start with a number that is not pay: "| $300k base | 1750 Billables" (2026-12-15 database audit).
      !(amount.test(segs[i + 2] ?? '') && HAS_PAY_MARK.test(segs[i + 2] ?? '')) &&
      !/\d[kKmM]?$/.test(segs[i - 2])
    ) {
      segs.splice(i - 1, 2, '', '')
    }
  }
  t = segs.join('')

  // 2c. Pay at the end of a part, after a space: "BMW Master Technician Mechanic $50-$65 an hr - Relocation assistance in
  // Laurel" (2026-12-04 quality snapshot, odd_title). The same rule as step 3, for every part but the last (step 3 takes
  // that one): never after "bonus", and the part must still read as words.
  const partTail = new RegExp(String.raw`\s+(${PAY})\s*$`, 'i')
  const parts2 = t.split(/(\s+[-–|]\s+)/)
  for (let i = 0; i < parts2.length - 1; i += 2) {
    // "+ Bonuses" after it too: "CRNA $210K + Bonuses | Outpatient GI" (2026-12-14 database audit).
    const part = HAS_PAY_MARK.test(parts2[i]) ? parts2[i].replace(PAY_EXTRAS, '') : parts2[i]
    const pm = partTail.exec(part)
    if (!pm || !isPay(pm[1])) continue
    const rest = part.slice(0, pm.index)
    if (/\bbonus\s*$/i.test(rest) || !/[A-Za-z]{2,}/.test(rest)) continue
    parts2[i] = rest
  }
  t = parts2.join('')

  // 2d. Pay as the last part with a place in brackets after it: "General Dentist - Starting $275,000 (Santa Maria)" ->
  // "General Dentist (Santa Maria)" (2026-12-05 quality snapshot). Only a bracket of words that is not about pay.
  const placeAfterPay = new RegExp(String.raw`\s+[-–|]\s+(${PAY})\s*(\([A-Za-z][A-Za-z .'-]*\))\s*$`, 'i')
  const pp = placeAfterPay.exec(t)
  if (pp && isPay(pp[1]) && !/\b(?:plus|bonus|equity|benefits|commission|ote|base|doe)\b/i.test(pp[2])) {
    t = `${t.slice(0, pp.index)} ${pp[2]}`
  }

  // 3. Pay at the end, after a separator or a space: "Financial Controller - 100k-140k", "Attorney ... Los Angeles 160K".
  // After an em dash too: "… Research — $600,000–$1,300,000/year" (2026-12-15 database audit).
  const tail = new RegExp(String.raw`(?:\s*[-–—|:,]\s*|\s+)(${PAY})\s*$`, 'i')
  // Pay with "+ equity" / "plus Bonus" after it ends the title the same way: "… | Up to $195K plus Bonus".
  const extras = /\$|£|€|\d\s?[kK]\b/.test(t) ? PAY_EXTRAS.exec(t) : null
  if (extras && tail.test(t.slice(0, extras.index))) t = t.slice(0, extras.index)
  const m = tail.exec(t)
  // An amount after "bonus" is the bonus, not the job's pay: "... - SIGN-ON BONUS UP TO $10,000" (2026-11-30 dry run).
  // Nor when what is left still holds pay or ends on a joining word: "Family Law Attorney $450k Total w/ $280k Base!" lost
  // only "$280k Base!" and kept "… $450k Total w/" (2026-12-11 dry run).
  const left = m ? t.slice(0, m.index) : ''
  const dangling = HAS_PAY_MARK.test(left) || /(?:\bw\/|\b(?:with|and|or|plus|total)|[&+])\s*$/i.test(left)
  if (m && isPay(m[1]) && !/\bbonus\s*$/i.test(left) && !dangling) t = left

  t = t.replace(/\s*[-–—|:,]\s*$/, '').replace(/\s+/g, ' ').trim()
  // Unless what is left still reads as a title (a word of two letters or more), keep the original. Spacing alone is not a
  // reason to rewrite a title (25 of 1,000 live freehire titles, 2026-11-24, differed only in spacing).
  if (t === original.replace(/\s+/g, ' ').trim()) return original
  return t.length >= 3 && /[A-Za-z]{2,}/.test(t) ? t : original
}
