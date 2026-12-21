import './globals.css'
import type { Metadata } from 'next'
import type { Viewport } from 'next'
import localFont from 'next/font/local'
import Script from 'next/script'


import { Footer } from '@/components/layout/Footer'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { FeedbackWidget } from '@/components/feedback/FeedbackWidget'
import { HideOnAdmin } from '@/components/layout/HideOnAdmin'
import { JobAlertPopup } from '@/components/alerts/JobAlertPopup'
import ErrorTracker from '@/components/ErrorTracker'
import { ScrollReveal } from '@/components/ui/ScrollReveal'
import { RouteTransition } from '@/components/ui/RouteTransition'
import { GtmStartIfMissing } from '@/components/analytics/GtmStartIfMissing'
import { BOT_CHECK_JS } from '../lib/analytics/botVisitor'
import { getSiteUrl } from '../lib/seo/site'
import { PreloadResources } from './preload-resources'

// Only a well-formed GA4 id is ever written into the page.
const GA_MEASUREMENT_ID = /^G-[A-Z0-9]{4,16}$/.test(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? '')
  ? process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID
  : null

const SITE_URL = getSiteUrl()

// Self-hosted variable fonts (Latin subset): no third-party request, and next/font generates size-adjusted
// fallbacks so swapping in the web font does not shift the layout.
const bodyFont = localFont({
  src: './fonts/InstrumentSans.woff2',
  variable: '--font-instrument',
  weight: '400 700',
  display: 'swap',
})
const displayFont = localFont({
  src: './fonts/BricolageGrotesque.woff2',
  variable: '--font-bricolage',
  weight: '200 800',
  display: 'swap',
})
// Outfit ExtraBold is used only for the "six fig jobs" wordmark; it is preloaded because the logo is above the fold.
const logoFont = localFont({
  src: './fonts/Outfit.woff2',
  variable: '--font-logo',
  weight: '100 900',
  display: 'swap',
})
const monoFont = localFont({
  src: './fonts/JetBrainsMono.woff2',
  variable: '--font-jetbrains',
  weight: '400 800',
  display: 'swap',
  preload: false, // only salary figures use it; fetched when first needed
})

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: '$100k+ Jobs | High-Paying Six Figure Positions',
    template: '%s',
  },
  description:
    'Find $100k+ jobs with clear salary ranges and trusted employers. Premium roles across engineering, product, data, and design.',
  robots: process.env.NEXT_PUBLIC_SITE_URL?.includes('staging')
    ? { index: false, follow: false }
    : undefined,
  // NOTE: No global canonical here — each page sets its own via generateMetadata.
  // A global canonical pointing to the homepage would create canonical conflicts at scale.
  // Default OG image for pages that don't have a dynamic opengraph-image.tsx
  openGraph: {
    siteName: 'Six Figure Jobs',
    type: 'website',
    locale: 'en_US',
    images: [
      {
        url: `${SITE_URL}/og-image.png`,
        width: 1200,
        height: 630,
        alt: 'Six Figure Jobs: jobs that pay $100k+',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@6figjobs',
    images: [`${SITE_URL}/og-image.png`],
  },
  // Icons come from the file conventions in app/: icon.svg, favicon.ico and apple-icon.png.
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Light only: no dark theme. colorScheme keeps native form controls and scrollbars light too.
  colorScheme: 'light',
  themeColor: '#f4f6f5',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html
      lang="en"
      className={`light h-full ${bodyFont.variable} ${displayFont.variable} ${logoFont.variable} ${monoFont.variable}`}
    >
      <head>
        {/* Google Tag Manager: first element in <head>, snippet as Google gave it plus one line that skips bots and
            headless browsers (BOT_CHECK_JS, issue #336). Not on the admin console (/ubaid93), so the owner's own visits
            there are not counted as traffic. */}
        <HideOnAdmin>
          <script
          dangerouslySetInnerHTML={{
            __html: `(function(w,d,s,l,i){if((${BOT_CHECK_JS})(w))return;w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','GTM-PV6WJZ8J');`,
          }}
        />
        </HideOnAdmin>
        {/* Public job feeds, so feed readers and aggregators can find them from any page. */}
        <link rel="alternate" type="application/rss+xml" title="Newest $100k+ jobs" href="/feeds/jobs.rss" />
        <link rel="alternate" type="application/rss+xml" title="Newest remote $100k+ jobs" href="/feeds/remote-jobs.rss" />
      </head>
      <body className="min-h-full bg-background text-foreground">
        {/* Google Tag Manager (noscript): right after the opening <body> tag */}
        <HideOnAdmin>
          <noscript>
            <iframe
              src="https://www.googletagmanager.com/ns.html?id=GTM-PV6WJZ8J"
              height="0"
              width="0"
              style={{ display: 'none', visibility: 'hidden' }}
            />
          </noscript>
        </HideOnAdmin>
        <PreloadResources />
        <HideOnAdmin>
          <GtmStartIfMissing id="GTM-PV6WJZ8J" />
        </HideOnAdmin>
        <div className="flex min-h-screen flex-col">
          <HideOnAdmin>
            <SiteHeader />
          </HideOnAdmin>

          <div id="main-content" className="flex-1">
            {children}
          </div>

          <HideOnAdmin>
            <Footer />
          </HideOnAdmin>
        </div>
        <HideOnAdmin>
          <FeedbackWidget />
          <JobAlertPopup />
        </HideOnAdmin>
        <ErrorTracker />
        <ScrollReveal />
        <RouteTransition />
        {/* Analytics: not on the admin console (/ubaid93), so the owner's own visits there are not counted. gtag.js and
            Clarity are skipped for bots and headless browsers (BOT_CHECK_JS, issue #336). */}
        <HideOnAdmin>
          {/* SourceTrack attribution tag (loads before the other analytics scripts below) */}
          <Script src="https://api.srctk.com/tracker.min.js" strategy="afterInteractive" data-site-key="929382d1-ca2b-4559-9896-580f499039f6" />
          {/* Google Analytics 4: loads only when NEXT_PUBLIC_GA_MEASUREMENT_ID is set to a G- id (inlined at build time) */}
          {GA_MEASUREMENT_ID ? (
            <>
              <Script id="google-analytics" strategy="afterInteractive">
                {`if(!(${BOT_CHECK_JS})(window)){var g=document.createElement('script');g.async=true;g.src='https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}';document.head.appendChild(g);window.dataLayer=window.dataLayer||[];window.gtag=function(){dataLayer.push(arguments);};gtag('js',new Date());gtag('config','${GA_MEASUREMENT_ID}');}`}
              </Script>
            </>
          ) : null}
          {/* Microsoft Clarity (project zagoogkx9a) */}
          <Script id="microsoft-clarity" strategy="afterInteractive">
            {`(function(c,l,a,r,i,t,y){
    if((${BOT_CHECK_JS})(c))return;
    c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
    t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i+"?ref=bwt";
    y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
})(window, document, "clarity", "script", "zagoogkx9a");`}
          </Script>
        </HideOnAdmin>
      </body>
    </html>
  )
}
