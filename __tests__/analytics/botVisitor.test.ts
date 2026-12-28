import vm from 'node:vm'
import { BOT_CHECK_JS, BOT_SCREEN_SIZES, isBotVisitor, type VisitorSignals } from '../../lib/analytics/botVisitor'

// The inline version, run the way the <head> snippet runs it: `(BOT_CHECK_JS)(window)`.
const inlineCheck = vm.runInNewContext(`(${BOT_CHECK_JS})`) as (w: unknown) => boolean
function inlineIsBot({ webdriver, userAgent, screenWidth, screenHeight }: VisitorSignals): boolean {
  return inlineCheck({ navigator: { webdriver, userAgent }, screen: { width: screenWidth, height: screenHeight } })
}

// Both implementations must give the same answer on every case.
function bothSay(signals: VisitorSignals): boolean {
  const ts = isBotVisitor(signals)
  expect(inlineIsBot(signals)).toBe(ts)
  return ts
}

const REAL_UAS = {
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
  firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
  chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
  samsungAndroid:
    'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  cubotAndroid:
    'Mozilla/5.0 (Linux; Android 11; CUBOT X50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
  linkedinInApp:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.31',
}

const REAL_SIZES: Array<[number, number]> = [
  [1280, 800],
  [390, 844],
  [1920, 1080],
  [1536, 864],
  [1440, 900],
  [1366, 768],
  [2560, 1440],
  [1280, 720],
  [412, 915],
  [360, 800],
  [430, 932],
  [768, 1024],
  [1024, 768],
  [600, 800],
]

describe('isBotVisitor: real visitors load analytics', () => {
  it.each(Object.entries(REAL_UAS))('%s at every common size', (_name, userAgent) => {
    for (const [screenWidth, screenHeight] of REAL_SIZES) {
      expect(bothSay({ webdriver: false, userAgent, screenWidth, screenHeight })).toBe(false)
    }
  })

  it('treats a missing webdriver flag (older browsers) as a person', () => {
    expect(bothSay({ userAgent: REAL_UAS.safariIphone, screenWidth: 390, screenHeight: 844 })).toBe(false)
  })
})

describe('isBotVisitor: bots and headless browsers do not', () => {
  it('navigator.webdriver === true', () => {
    expect(bothSay({ webdriver: true, userAgent: REAL_UAS.chromeWindows, screenWidth: 1920, screenHeight: 1080 })).toBe(
      true,
    )
  })

  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)',
    'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
    'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/142.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
    'Mozilla/5.0 (Unknown; Linux x86_64) AppleWebKit/538.1 (KHTML, like Gecko) PhantomJS/2.1.1 Safari/538.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 PTST/250101.123456',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 crawler',
    'curl/8.5.0',
    'python-requests/2.32.3',
    'Wget/1.21.4',
  ])('crawler or headless UA: %s', (userAgent) => {
    expect(bothSay({ webdriver: false, userAgent, screenWidth: 1920, screenHeight: 1080 })).toBe(true)
  })

  it.each(BOT_SCREEN_SIZES)('screen %s, even with a normal UA', (size) => {
    const [screenWidth, screenHeight] = size.split('x').map(Number)
    for (const userAgent of [REAL_UAS.chromeWindows, REAL_UAS.safariMac, REAL_UAS.chromeAndroid]) {
      expect(bothSay({ webdriver: false, userAgent, screenWidth, screenHeight })).toBe(true)
    }
  })

  it('lists exactly the sizes chosen in issue #336', () => {
    expect(BOT_SCREEN_SIZES).toEqual(['800x600', '1024x1024', '1600x1600', '1280x1200', '1280x900'])
  })
})

describe('BOT_CHECK_JS', () => {
  it('answers false (loads analytics) if reading a signal throws', () => {
    const throwing = {
      get navigator() {
        throw new Error('blocked')
      },
    }
    expect(inlineCheck(throwing)).toBe(false)
  })

  it('stays ES5 so it parses in old browsers', () => {
    expect(BOT_CHECK_JS).not.toMatch(/=>|`|\blet\b|\bconst\b|\?\.|\?\?|\(\?<[=!]/)
  })
})
