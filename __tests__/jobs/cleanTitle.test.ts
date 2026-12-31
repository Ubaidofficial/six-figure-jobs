import { cleanJobTitle } from '../../lib/jobs/cleanTitle'

describe('cleanJobTitle', () => {
  it.each([
    // Live, 2026-11-24 (freehire, LinkedIn postings by Jobot).
    ['Attorney---Commercial Real Estate---Charlotte---$120k-$180k', 'Charlotte, NC', 'Attorney - Commercial Real Estate'],
    ['Sr. Attorney---Tax Attorney---Charlotte---$180k-$225k', 'Charlotte, NC', 'Sr. Attorney - Tax Attorney'],
    ['Staff Engineer - Payments (150K-200K)', null, 'Staff Engineer - Payments'],
    // Live, 2026-11-24 dry run: the pay went but "to" stayed.
    ['Audit Senior (Non Profit OR For Profit) - Public - to $120k', null, 'Audit Senior (Non Profit OR For Profit) - Public'],
    ['Engineering Manager - from $150k', null, 'Engineering Manager'],
    ['AI Engineer South London Hybrid £100-150k', null, 'AI Engineer South London Hybrid'],
    ['Data Engineer - Berlin - €90,000', null, 'Data Engineer - Berlin'],
    ['Family Nurse Practitioner – Outpatient Primary Care | Connecticut | $120K–$145K+ Base', null, 'Family Nurse Practitioner – Outpatient Primary Care | Connecticut'],
    ['Firmware / HW Engineering Manager (Austin): $180-200K', null, 'Firmware / HW Engineering Manager (Austin)'],
    ['Financial Controller - 100k-140k', null, 'Financial Controller'],
    ['Attorney (Insurance Coverage) Los Angeles 160K', null, 'Attorney (Insurance Coverage) Los Angeles'],
    ['Senior Product Manager [$180k + equity]', null, 'Senior Product Manager'],
    ['Nurse Practitioner | $140,000 - $160,000', null, 'Nurse Practitioner'],
    ['Data Engineer - $165K/yr', null, 'Data Engineer'],
    ['Controller---Manufacturing---Up to $150k', 'Dallas, TX', 'Controller - Manufacturing'],
    // Live, 2026-11-29 quality snapshot (odd_title, freehire): hourly pay at the end was not read as pay.
    ['Clinical Services Director - Fully Remote | Up to $120/hr', null, 'Clinical Services Director - Fully Remote'],
    // Variants of the same hourly suffix.
    ['Nurse Practitioner - $85-$95 an hour', null, 'Nurse Practitioner'],
    ['Staff Pharmacist (Remote) - $70/hour', null, 'Staff Pharmacist (Remote)'],
    ['Locum Physician ($150 per hour)', null, 'Locum Physician'],
    // Live, 2026-11-30 quality snapshot (odd_title, freehire): pay as one comma-separated part of a bracket.
    [
      'Member of Technical Staff, Research Engineering (RL) (Remote, Full-time, $200k–$300k/yr) — Micro1 via AI Gig Scout',
      null,
      'Member of Technical Staff, Research Engineering (RL) (Remote, Full-time) — Micro1 via AI Gig Scout',
    ],
    ['Director of Robotics Research (Remote, Full-time, $250k–$350k/yr) — Micro1 via AI Gig Scout', null, 'Director of Robotics Research (Remote, Full-time) — Micro1 via AI Gig Scout'],
    // Live, 2026-12-01 quality snapshot (odd_title, freehire): pay as a whole middle part.
    ['Corporate Senior Associate - $225K-$275K - New York, Remote', null, 'Corporate Senior Associate - New York, Remote'],
    ['Insurance Defense Associate - $130K-$140K - US, Remote', null, 'Insurance Defense Associate - US, Remote'],
    ['Employment Defense Senior Associate - $125K-$180K - Los Angeles, Remote', null, 'Employment Defense Senior Associate - Los Angeles, Remote'],
    ['Staff Engineer | $200k-$250k | Remote', null, 'Staff Engineer | Remote'],
    // Live, 2026-12-01 dry run: a range written across " - " is one part.
    ['Lead Software Engineer - Java - Investment Bank - London - £100K - £130K - On-site 5 days a week', null, 'Lead Software Engineer - Java - Investment Bank - London - On-site 5 days a week'],
    ['Senior Data Engineer, Payments - $110,000 - $130,000 A Year - Remote', null, 'Senior Data Engineer, Payments - Remote'],
    // Live, 2026-12-04 quality snapshot (odd_title, freehire): pay at the end of a part, not of the whole title.
    ['Laurel City BMW Master Technician Mechanic $50-$65 an hr - Relocation assistance in Laurel', null, 'Laurel City BMW Master Technician Mechanic - Relocation assistance in Laurel'],
    ['Madison City BMW Master Technician Mechanic $50-$65 an hr - Relocation assistance in Madison', null, 'Madison City BMW Master Technician Mechanic - Relocation assistance in Madison'],
    ['Staff Engineer $200k-$250k | Remote', null, 'Staff Engineer | Remote'],
    // Live, 2026-12-05 quality snapshot (odd_title, freehire): "Starting" pay, with the place in brackets after it.
    ['General Dentist - Starting $275,000 (Santa Maria)', null, 'General Dentist (Santa Maria)'],
    ['Physical Therapist - Starting at $120K', null, 'Physical Therapist'],
    // Live, 2026-12-07 quality snapshot (odd_title, freehire): words before "equity" / "bonus" after the pay.
    ['Senior/Principal Lead Delivery Engineer - Automotive ($165K - $295K + Competitive equity) - Physics AI for Automotive', null, 'Senior/Principal Lead Delivery Engineer - Automotive - Physics AI for Automotive'],
    ['Healthcare Litigation Attorney | Remote / Hybrid | Up to $195K plus Bonus', null, 'Healthcare Litigation Attorney | Remote / Hybrid'],
    ['Staff Engineer - $200k + Equity', null, 'Staff Engineer'],
    // Live, 2026-12-07 dry run: the first version of this rule dropped every part after "+ commission" / "plus Bonus".
    ['Sales Director – £90k–£100k + Uncapped Commission – UK (Remote)', null, 'Sales Director – UK (Remote)'],
    ['Family Law Associate Attorney – $185,000–$225,000 Plus Bonus | Work from Home | San Francisco Bay Area', null, 'Family Law Associate Attorney | Work from Home | San Francisco Bay Area'],
    ['Senior Backend Engineer | AI FinTech SaaS | £100-160k + Equity | London, Hybrid', null, 'Senior Backend Engineer | AI FinTech SaaS | London, Hybrid'],
    ['Principal AI Security Researcher, San Francisco, PhD, ML, Python, $250k-$300k base plus bonus and equity', null, 'Principal AI Security Researcher, San Francisco, PhD, ML, Python'],
    // Live, 2026-12-01 dry run: half of this range was removed ("Remote (US) - $320K + Equity"), so it was left alone
    // until the whole "pay + equity" ending could be removed (2026-12-07).
    ['Staff Backend Engineer | Data & AI Marketing Platform | Remote (US) | $180K - $320K + Equity', null, 'Staff Backend Engineer | Data & AI Marketing Platform | Remote (US)'],
  ])('%s -> %s', (title, location, expected) => {
    expect(cleanJobTitle(title, { location })).toBe(expected)
  })

  it.each([
    'Senior Software Engineer',
    'Senior Engineer, 401k plan administration',
    'Director, 100K Club Partnerships',
    'Technical Lead, AI-Native Software Engineering (hybrid) - 2025652',
    'C++ Engineer (3D graphics)',
    'Head of $1B Fund Operations',
    'Manager (Team of 12k users)',
    'VP, Sales (EMEA)',
    'HR Business Partner - 24/7 Operations',
    'Data Engineer (Remote, Full-time)',
    'Sales Director (EMEA, 401k match)',
    // Live, 2026-11-30 dry run: a sign-on bonus is not the job's pay, and dropping it left "- SIGN-ON BONUS".
    'Information Systems Security Officer (ISSO) III - SIGN-ON BONUS UP TO $10,000',
    // An amount after a "bonus" part is the bonus, in the middle too.
    'Registered Nurse - Sign-On Bonus - $10,000 - Night Shift',
    // Live, 2026-12-01: a bonus is not the job's pay.
    'Full time Hospice On Call After Hours RN with $15,000 New Hire Bonus + PENSION',
    // A requisition number in the middle is not pay.
    'Data Engineer - 2025652 - Remote',
    // Live, 2026-12-04: a project size, not pay.
    'Superintendent ($30M+ Ground Up Projects)',
    // Live, 2026-12-05: funding, not pay.
    'Lead Delivery Engineer | Defense Simulation (CFD/FEA) | Series B Physics AI | $187M Raised',
    // Live, 2026-12-07: a sign-on bonus is not the job's pay.
    'Senior Spacecraft Systems Engineer - Fault Management – $25K Sign On Bonus',
    // A place after the extras: the pay stays rather than the place going.
    'Near Los Angeles - Psychiatrist - hybrid - to $360K + benefits in Upland',
    // The bracket after the pay is not a place.
    'General Dentist - Starting $275,000 (plus bonus)',
    // Pay with OTE or after a bonus at the end of a part is left alone, as at the end of the title.
    'Account Executive $150K OTE - Remote',
    'Registered Nurse Sign-On Bonus $10,000 - Night Shift',
    // A number that is not pay at the end of a part.
    'Director, 100K Club - Partnerships',
  ])('leaves "%s" alone', (title) => {
    expect(cleanJobTitle(title)).toBe(title)
  })

  it('does not rewrite a title only to change its spacing', () => {
    expect(cleanJobTitle('Strategy Manager ')).toBe('Strategy Manager ')
    expect(cleanJobTitle('Physical Therapist  - Dallas')).toBe('Physical Therapist  - Dallas')
  })

  it('cleans pay at the end of a long pipe title (live)', () => {
    expect(cleanJobTitle('Lead Platform Engineer | DevOps and On-Prem | First Platform Hire | 1-2% Equity | $220K-$300K')).toBe(
      'Lead Platform Engineer | DevOps and On-Prem | First Platform Hire | 1-2% Equity',
    )
    expect(cleanJobTitle('Senior Project Manager ($150k-$190k)')).toBe('Senior Project Manager')
  })

  // theproviderfinder on freehire, odd_title at the 2026-12-10 quality snapshot: "+ Productivity Incentives" kept the pay in.
  it('removes pay followed by incentives (live)', () => {
    expect(cleanJobTitle('Family Medicine Physician – $270K–$325K + Productivity Incentives | Connecticut')).toBe(
      'Family Medicine Physician | Connecticut',
    )
    expect(cleanJobTitle('Hospitalist – $300K plus Incentive')).toBe('Hospitalist')
  })

  // 2026-12-11 quality snapshot (odd_title, 154): "(BASE)" in brackets after the pay, and a "!" after it. ("$140K–$220K
  // OTE" and "$60,000 Retention Bonus" stay, as decided on 2026-12-07: see the titles left alone above.)
  it('removes pay followed by (BASE) or "!" (live)', () => {
    expect(cleanJobTitle('Tax Manager - Up to $155k!')).toBe('Tax Manager')
    expect(cleanJobTitle('Attorney - Personal Injury - $250k-$350k (BASE)')).toBe('Attorney - Personal Injury')
  })

  // The 2026-12-11 dry run after #347: a title with two amounts lost only the last, leaving "… $450k Total w/".
  it('keeps a title whose pay would leave another amount or a dangling word behind (live)', () => {
    expect(cleanJobTitle('Family Law Attorney $450k Total w/ $280k Base!')).toBe('Family Law Attorney $450k Total w/ $280k Base!')
  })

  // 2026-12-14 database audit (odd_title, every listed job): "+ Bonuses", and pay followed by "annually", "salary",
  // "Potential" or a currency code, or written "Upto".
  it.each([
    ['CRNA $210K + Bonuses | Outpatient GI | 40 Hrs Weekdays Only', 'CRNA | Outpatient GI | 40 Hrs Weekdays Only'],
    ['Family Law Attorney | Hybrid | Up to $250K + Bonuses', 'Family Law Attorney | Hybrid'],
    ['Nurse Practitioner – Albany, NY - Up to $130,000 annually', 'Nurse Practitioner – Albany, NY'],
    ['Per Diem PT & PTA Oahu - Your Patients, Your Schedule, $100K-$120K Potential', 'Per Diem PT & PTA Oahu - Your Patients, Your Schedule'],
    ['Staff Data Scientist, Marketing Science ($400k - $500k salary + bonus)', 'Staff Data Scientist, Marketing Science'],
    [
      'Family Medicine Physician – 4-Day Workweek | $400K–$500K+ Potential | Seattle Area | PSLF Eligible',
      'Family Medicine Physician – 4-Day Workweek | Seattle Area | PSLF Eligible',
    ],
    [
      'Family Medicine Physician (MD/DO) – Full-Time | 4-Day Workweek | Upto $400,000–$500,000+ Annually | Seattle Area, Washington',
      'Family Medicine Physician (MD/DO) – Full-Time | 4-Day Workweek | Seattle Area, Washington',
    ],
    ['Platform Engineer / DevOps Engineer - Elite FinTech - $150,000-$300,000 CAD +Bonus', 'Platform Engineer / DevOps Engineer - Elite FinTech'],
  ])('cleans "%s" (live)', (title, cleaned) => {
    expect(cleanJobTitle(title)).toBe(cleaned)
  })

  // 2026-12-15 database audit (odd_title): a million-dollar range after an em dash, and a pay-only middle part followed by
  // a part that starts with a number but is not pay.
  it.each([
    [
      'Remote | Member of Technical Staff, Coding Agent Research & Evaluations — $600,000–$1,300,000/year',
      'Remote | Member of Technical Staff, Coding Agent Research & Evaluations',
    ],
    [
      'Remote | Member of Technical Staff, Robotics & Embodied AI Research — $500,000–$1,500,000/year',
      'Remote | Member of Technical Staff, Robotics & Embodied AI Research',
    ],
    ['REMOTE Real Estate Transactional Attorney | $300k base | 1750 Billables', 'REMOTE Real Estate Transactional Attorney | 1750 Billables'],
  ])('cleans "%s" (live, 2026-12-15)', (title, cleaned) => {
    expect(cleanJobTitle(title)).toBe(cleaned)
  })

  it.each([
    // A one-digit amount needs thousands groups to count: these are bonuses or other numbers, not the job's pay.
    'Service Business Leader - $5K SIGN-ON BONUS',
    'Rust Software Developer - MES ($10k Sign-on)',
    'Fixed Wing Pilot - Amarillo, TX - $60,000 Retention Bonus - 14/14 - Company-Paid Travel',
    'Lead Delivery Engineer | Defense Simulation (CFD/FEA) | Series B Physics AI | $187M Raised',
  ])('still leaves "%s" alone', (title) => {
    expect(cleanJobTitle(title)).toBe(title)
  })

  // 2026-12-26 database audit (odd_title): pay as a " | " part inside brackets, and pay written "Salary - $160,000".
  it.each([
    ['Financial Research Scientist (Remote | $400K–$800K/year)', 'Financial Research Scientist (Remote)'],
    ['Legal Researcher (Remote | $400K–$800K/year)', 'Legal Researcher (Remote)'],
    ['Electrical Hardware Engineer, San Francisco, CA (Salary - $160,000)', 'Electrical Hardware Engineer, San Francisco, CA'],
    ['Data Engineer (Hybrid | London | £90k)', 'Data Engineer (Hybrid | London)'],
  ])('cleans "%s" (live, 2026-12-26)', (title, cleaned) => {
    expect(cleanJobTitle(title)).toBe(cleaned)
  })

  it.each([
    // Bonuses and OTE in brackets stay, as decided on 2026-12-07.
    'Physician - PACE ($25K Sign-On Bonus)',
    'Sales Lead (Remote | $200K OTE)',
  ])('still leaves "%s" alone (2026-12-26)', (title) => {
    expect(cleanJobTitle(title)).toBe(title)
  })

  // 2026-12-29 database audit (odd_title): a percentage before "Equity" after the pay, and a "--" chain (two dashes).
  it.each([
    [
      "Founding Product Engineer - Python | DeepTech AI | £100k-200k Base + 1-2% Equity | London, Hybrid",
      'Founding Product Engineer - Python | DeepTech AI | London, Hybrid',
    ],
    ['Senior Engineer - $180k + 0.5% equity', 'Senior Engineer'],
    [
      'Attorney--Personal Injury Defense--Dana Point, CA--$185k-$215k--WFH options!',
      'Attorney - Personal Injury Defense - Dana Point, CA - WFH options!',
    ],
  ])('cleans "%s" (live, 2026-12-29)', (title, cleaned) => {
    expect(cleanJobTitle(title)).toBe(cleaned)
  })

  it.each([
    // " -- " with spaces is a dash in prose, not a chain, and a "--" title with no pay is left as written.
    'Litigation Partner -- Business & Commercial, Labor & Employment ($500K+ book required)',
    'Attorney--Personal Injury Defense--Dana Point, CA',
  ])('still leaves "%s" alone (2026-12-29)', (title) => {
    expect(cleanJobTitle(title)).toBe(title)
  })

  // 2026-12-31 database audit (odd_title): "Base +" with nothing after the plus.
  it.each([
    [
      'Family Medicine Physician | $280K–$320K Base + | Seattle, WA | 4-Day Workweek',
      'Family Medicine Physician | Seattle, WA | 4-Day Workweek',
    ],
    ['Hospitalist - $300k base+', 'Hospitalist'],
  ])('cleans "%s" (live, 2026-12-31)', (title, cleaned) => {
    expect(cleanJobTitle(title)).toBe(cleaned)
  })

  it.each([
    // A bonus after the plus is still kept, as decided on 2026-12-07.
    'Ohio Licensed NP - Full-Time Primary Care - $110K-$130K + $5K Sign-On',
  ])('still leaves "%s" alone (2026-12-31)', (title) => {
    expect(cleanJobTitle(title)).toBe(title)
  })

  it.each([
    // Amounts that are not the job's pay stay.
    'Key Account Executive (Accounts $50 million - $1 billion) - Eastern US',
    'Litigation Partner -- Business & Commercial, Labor & Employment ($500K+ book required)',
    // Perks after the pay, and pay before the job, are left as they are.
    'CRNA - Pasteur Plaza Surgery Center | $360k + No Call or Weekends!',
    '$230k – Founding Backend Engineer – Prediction Markets – New York',
  ])('leaves "%s" alone', (title) => {
    expect(cleanJobTitle(title)).toBe(title)
  })

  it('keeps a title with "!" but no pay', () => {
    expect(cleanJobTitle('Join Us!')).toBe('Join Us!')
  })

  it('never returns an empty or near-empty title', () => {
    expect(cleanJobTitle('$150k')).toBe('$150k')
    expect(cleanJobTitle('---$120k---')).toBe('---$120k---')
  })
})
