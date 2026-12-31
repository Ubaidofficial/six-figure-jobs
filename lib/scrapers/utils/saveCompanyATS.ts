// lib/scrapers/utils/saveCompanyATS.ts

import slugify from 'slugify'

import { detectAtsFromUrl } from '../../normalizers/ats'
import { prisma } from '../../prisma'
import { isSupportedAtsProvider } from '../ats/types'
import { detectATS, getCompanyJobsUrl, isExternalToHost, type ATSType } from './detectATS'

function isScrapeDryRun(): boolean {
  return process.env.SCRAPE_DRY_RUN === '1' || process.env.DRY_RUN === '1'
}

function isCompanySlugCollision(err: any): boolean {
  if (!err || err.code !== 'P2002') return false

  const target = err?.meta?.target
  if (Array.isArray(target)) return target.includes('companySlug')
  if (typeof target === 'string') return target.includes('companySlug')
  return false
}

export async function saveCompanyATS(
  companyName: string,
  jobAtsUrl: string,
  discoveredBy: string,
): Promise<void> {
  if (isScrapeDryRun()) {
    return
  }

  const cleanedCompanyName = String(companyName || '').trim()
  if (!cleanedCompanyName) return
  if (cleanedCompanyName.toLowerCase() === 'unknown company') return

  const cleanedJobAtsUrl = String(jobAtsUrl || '').trim()
  if (!cleanedJobAtsUrl) return

  const atsType: ATSType = detectATS(cleanedJobAtsUrl)
  if (!isSupportedAtsProvider(atsType)) return
  // getCompanyJobsUrl leaves a Workday job link as it is: save the career site it belongs to, not the one job.
  const boardUrl = atsType === 'workday' ? detectAtsFromUrl(cleanedJobAtsUrl)?.atsUrl : getCompanyJobsUrl(cleanedJobAtsUrl, atsType)
  if (!boardUrl) return
  const atsUrl = boardUrl.replace(/\/+$/, '')
  if (atsType === 'workday' && new URL(atsUrl).pathname === '/') return // names no career site, so it cannot be read

  let companySlug =
    slugify(cleanedCompanyName, {
      lower: true,
      strict: true,
      trim: true,
    }) || ''

  if (!companySlug) {
    try {
      companySlug = new URL(atsUrl).hostname.split('.')[0].toLowerCase()
    } catch {
      companySlug = 'unknown'
    }
  }

  try {
    // One board per company: the first one found stays. Checked first, since the write below would fail on companySlug.
    const known = await prisma.companyATS.findUnique({ where: { companySlug }, select: { atsUrl: true } })
    if (known && known.atsUrl !== atsUrl) return

    await prisma.companyATS.upsert({
      where: { atsUrl },
      update: {
        companyName: cleanedCompanyName,
        companySlug,
        atsType,
        discoveredBy,
        isActive: true,
      },
      create: {
        companyName: cleanedCompanyName,
        companySlug,
        atsType,
        atsUrl,
        discoveredBy,
        isActive: true,
        jobCount: 0,
      },
    })
  } catch (err: any) {
    if (isCompanySlugCollision(err)) {
      console.log(`[CompanyATS] ⏭️  Skipping ${cleanedCompanyName} (slug collision)`)
      return
    }
    const msg = err?.message ? String(err.message) : String(err)
    console.error(`[CompanyATS] Error saving ${cleanedCompanyName} (${atsUrl}): ${msg}`)
  }
}

export function isDiscoverableExternalApplyLink(applyUrl: string, boardHost: string): boolean {
  return isExternalToHost(applyUrl, boardHost)
}
