/**
 * Browser side of the first-party analytics (server: src/server/analytics.ts).
 *
 * Every event carries an anonymous visitor id (random, kept in localStorage),
 * the device class, and the session's attribution: utm_* params from the
 * landing URL, else the external referrer's host. Attribution is captured once
 * per tab session so it survives client-side navigation into a story.
 *
 * Nothing is sent from automated browsers or after the owner opts out on /admin.
 */

const VID_KEY = 'gw-vid'
const ATTR_KEY = 'gw-attr'
const OPT_OUT_KEY = 'gw-no-track'

type EventType = 'view' | 'wrap' | 'play' | 'finish' | 'click'

interface Attribution {
  source: string | null
  medium: string | null
  campaign: string | null
  referrer: string | null
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

export function visitorId(): string {
  return safe(() => {
    let id = localStorage.getItem(VID_KEY)
    if (!id) {
      id = crypto.randomUUID()
      localStorage.setItem(VID_KEY, id)
    }
    return id
  }, 'no-storage')
}

function attribution(): Attribution {
  return safe(() => {
    const saved = sessionStorage.getItem(ATTR_KEY)
    if (saved) return JSON.parse(saved) as Attribution
    const params = new URLSearchParams(location.search)
    const refHost = document.referrer ? new URL(document.referrer).hostname.replace(/^www\./, '') : null
    const referrer = refHost && refHost !== location.hostname ? refHost : null
    const attr: Attribution = {
      source: params.get('utm_source') || params.get('ref') || referrer,
      medium: params.get('utm_medium'),
      campaign: params.get('utm_campaign'),
      referrer,
    }
    sessionStorage.setItem(ATTR_KEY, JSON.stringify(attr))
    return attr
  }, { source: null, medium: null, campaign: null, referrer: null })
}

export function setTrackingOptOut(optOut: boolean) {
  safe(() => (optOut ? localStorage.setItem(OPT_OUT_KEY, '1') : localStorage.removeItem(OPT_OUT_KEY)), undefined)
}

export function isTrackingOptedOut(): boolean {
  return safe(() => localStorage.getItem(OPT_OUT_KEY) === '1', false)
}

export function track(type: EventType, data: { username?: string; target?: string; status?: number } = {}) {
  if (typeof window === 'undefined' || navigator.webdriver || isTrackingOptedOut()) return
  const body = JSON.stringify({
    type,
    vid: visitorId(),
    path: location.pathname,
    device: window.innerWidth < 700 ? 'mobile' : 'desktop',
    ...attribution(),
    ...data,
  })
  const blob = new Blob([body], { type: 'application/json' })
  if (!navigator.sendBeacon?.('/api/t', blob)) {
    void fetch('/api/t', { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(() => {})
  }
}

/** A link to deep.space tagged so DeepSpace's own analytics credit this app and the spot it was clicked from. */
export function deepSpaceUrl(placement: string): string {
  const params = new URLSearchParams({
    utm_source: 'githubwrapped',
    utm_medium: 'referral',
    utm_campaign: 'made_with_deepspace',
    utm_content: placement,
  })
  return `https://deep.space/?${params}`
}
