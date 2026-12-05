import {
  detectAiCrawler,
  isImagePath,
  normalizeCrawlerPath,
  recordAiCrawlerHit,
  utcDay,
} from '../../lib/analytics/aiCrawlerHits'
import { pageKind } from '../../scripts/auditAiCrawlers'

describe('detectAiCrawler', () => {
  it('names the AI crawlers by the User-Agent they send', () => {
    expect(detectAiCrawler('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot')).toBe('ChatGPT-User')
    expect(detectAiCrawler('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot')).toBe('OAI-SearchBot')
    expect(detectAiCrawler('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)')).toBe('GPTBot')
    expect(detectAiCrawler('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)')).toBe('Claude-User')
    expect(detectAiCrawler('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)')).toBe('ClaudeBot')
    expect(detectAiCrawler('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)')).toBe('PerplexityBot')
    expect(detectAiCrawler('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)')).toBe('Perplexity-User')
  })

  it('leaves browsers, search engines and empty User-Agents out', () => {
    expect(detectAiCrawler('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15')).toBeNull()
    expect(detectAiCrawler('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBeNull()
    expect(detectAiCrawler('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)')).toBeNull()
    expect(detectAiCrawler('')).toBeNull()
    expect(detectAiCrawler(null)).toBeNull()
  })
})

describe('normalizeCrawlerPath', () => {
  it('drops the query string and a trailing slash, keeps the root', () => {
    expect(normalizeCrawlerPath('/jobs/software-engineer/?page=2')).toBe('/jobs/software-engineer')
    expect(normalizeCrawlerPath('/remote/')).toBe('/remote')
    expect(normalizeCrawlerPath('/')).toBe('/')
  })

  it('cuts very long paths', () => {
    expect(normalizeCrawlerPath('/' + 'a'.repeat(1000))).toHaveLength(300)
  })
})

describe('isImagePath', () => {
  it('spots generated social preview images', () => {
    expect(isImagePath('/job/senior-sales-executive-j-1885qhc/opengraph-image')).toBe(true)
    expect(isImagePath('/jobs/software-engineer/opengraph-image')).toBe(true)
    expect(isImagePath('/company/acme/twitter-image')).toBe(true)
    expect(isImagePath('/job/x-j-1/opengraph-image-1a2b3c')).toBe(true)
  })

  it('spots company logos', () => {
    expect(isImagePath('/logo/name/Terracon%20Consultants%2C%20Inc.')).toBe(true)
    expect(isImagePath('/logo/domain/clark.de')).toBe(true)
  })

  it('leaves pages alone, including slugs that mention images', () => {
    expect(isImagePath('/job/senior-sales-executive-j-1885qhc')).toBe(false)
    expect(isImagePath('/job/opengraph-image-designer-j-abc')).toBe(false)
    expect(isImagePath('/job/opengraph-image-designer')).toBe(false)
    expect(isImagePath('/jobs')).toBe(false)
    expect(isImagePath('/')).toBe(false)
    expect(isImagePath('/company/logo-labs')).toBe(false)
    expect(isImagePath('/logos')).toBe(false)
  })
})

describe('utcDay', () => {
  it('is the UTC date', () => {
    expect(utcDay(new Date('2026-12-05T23:30:00-05:00'))).toBe('2026-12-06')
  })
})

describe('recordAiCrawlerHit', () => {
  it('never touches the database under Jest', () => {
    expect(() => recordAiCrawlerHit({ userAgent: 'ChatGPT-User/1.0', method: 'GET', pathname: '/jobs' })).not.toThrow()
  })
})

describe('pageKind', () => {
  it('groups paths by their first segment', () => {
    expect(pageKind('/job/senior-engineer-j-abc')).toBe('/job')
    expect(pageKind('/jobs/location/united-states')).toBe('/jobs')
    expect(pageKind('/llms.txt')).toBe('/llms.txt')
    expect(pageKind('/')).toBe('/')
  })
})
