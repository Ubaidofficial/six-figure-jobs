// Bot and headless-browser visits must not load analytics (Google Tag Manager, gtag.js, Microsoft Clarity): GA4
// counted them as Direct sessions with no engagement (issue #336). One check, used by every place that loads a tag:
// `isBotVisitor` for React code, and `BOT_CHECK_JS`, the same check as source text, for the inline <script>s in
// app/layout.tsx, which cannot import modules. Both read the signals below; __tests__/analytics/botVisitor.test.ts
// runs them on the same cases.

// Crawlers and automation tools that name themselves in the User-Agent ("headless" covers HeadlessChrome).
// No lookbehind or other newer regex syntax: the pattern also runs in old browsers, inline.
export const BOT_UA_PATTERN =
  'bot|crawl|spider|slurp|headless|lighthouse|phantomjs|puppeteer|playwright|selenium|webdriver|' +
  'python-requests|python-urllib|curl/|wget|go-http-client|axios/|node-fetch|okhttp|java/|' +
  'facebookexternalhit|mediapartners-google|adsbot|apis-google|google-inspectiontool|pagespeed|gtmetrix|pingdom|ptst/'

// Real phones whose model name contains "bot" (CUBOT X30, ...): removed from the User-Agent before matching.
export const BOT_UA_FALSE_POSITIVES = 'cubot'

// screen.width x screen.height values that headless browsers report and no current device has (GA4, 2026-11-18 to
// 2026-12-07: 306 sessions at these sizes, 5 engaged). 800x600 is headless Chrome's default window; the others are
// square or non-standard sizes that bot farms set.
export const BOT_SCREEN_SIZES = ['800x600', '1024x1024', '1600x1600', '1280x1200', '1280x900']

export type VisitorSignals = {
  webdriver?: boolean
  userAgent?: string
  screenWidth?: number
  screenHeight?: number
}

export function isBotVisitor({ webdriver, userAgent, screenWidth, screenHeight }: VisitorSignals): boolean {
  if (webdriver === true) return true
  const ua = String(userAgent ?? '').replace(new RegExp(BOT_UA_FALSE_POSITIVES, 'gi'), '')
  if (new RegExp(BOT_UA_PATTERN, 'i').test(ua)) return true
  return BOT_SCREEN_SIZES.includes(`${screenWidth}x${screenHeight}`)
}

export function readVisitorSignals(w: Window): VisitorSignals {
  return {
    webdriver: w.navigator?.webdriver,
    userAgent: w.navigator?.userAgent,
    screenWidth: w.screen?.width,
    screenHeight: w.screen?.height,
  }
}

// The same check for inline scripts: `(${BOT_CHECK_JS})(window)` is true for a bot. ES5 only. If reading a signal
// throws, it answers false, so a real visitor never loses analytics because of the check itself.
export const BOT_CHECK_JS =
  'function(w){try{var n=w.navigator||{},s=w.screen||{};' +
  'if(n.webdriver===true)return true;' +
  `var ua=String(n.userAgent||'').replace(new RegExp(${JSON.stringify(BOT_UA_FALSE_POSITIVES)},'gi'),'');` +
  `if(new RegExp(${JSON.stringify(BOT_UA_PATTERN)},'i').test(ua))return true;` +
  `return ${JSON.stringify(BOT_SCREEN_SIZES)}.indexOf(s.width+'x'+s.height)>-1}catch(e){return false}}`
