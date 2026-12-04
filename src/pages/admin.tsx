/**
 * /admin — owner-only analytics dashboard.
 *
 * Sign in with the DeepSpace account that owns the app; GET /api/admin/stats
 * refuses everyone else (403). Opening this page as the owner also opts this
 * browser out of tracking, so your own testing does not inflate the numbers.
 */

import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { getAuthToken, signOut, useAuth } from 'deepspace'
import type { AdminStats } from '../server/analytics'
import { isTrackingOptedOut, setTrackingOptOut } from '../lib/track'

const BRICOLAGE = "'Bricolage Grotesque', sans-serif"
const MONO = "'JetBrains Mono', monospace"
const SPACE = "'Space Grotesk', sans-serif"
const INK = '#eaffd0'
const INK_SOFT = 'rgba(234,255,208,.62)'
const ACCENT = '#9bff5e'
const PANEL: CSSProperties = {
  background: 'rgba(234,255,208,.05)',
  border: '1px solid rgba(234,255,208,.12)',
  borderRadius: 18,
  padding: 20,
}

const RANGES: Array<[number, string]> = [
  [1, '24h'],
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [0, 'All time'],
]

type Row = Record<string, string | number | null>
type Load = { phase: 'loading' } | { phase: 'denied'; message: string } | { phase: 'error'; message: string } | { phase: 'ready'; stats: AdminStats }

const n = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0) || 0)
const fmt = (v: unknown) => n(v).toLocaleString()
const pct = (a: unknown, b: unknown) => (n(b) > 0 ? `${Math.round((n(a) / n(b)) * 100)}%` : '–')

export default function AdminPage() {
  const { isLoaded, isSignedIn } = useAuth()
  return (
    <div style={{ minHeight: '100vh', background: '#02160e', color: INK, fontFamily: SPACE }}>
      {!isLoaded ? null : isSignedIn ? <Dashboard /> : <SignIn />}
    </div>
  )
}

function SignIn() {
  const button = (provider: 'github' | 'google', label: string) => (
    <a
      href={`/api/auth/social-redirect?provider=${provider}&next=/admin`}
      style={{ ...pill, background: provider === 'github' ? ACCENT : 'transparent', color: provider === 'github' ? '#04140d' : INK, border: `1px solid ${provider === 'github' ? ACCENT : 'rgba(234,255,208,.3)'}` }}
    >
      {label}
    </a>
  )
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, textAlign: 'center' }}>
      <div style={{ fontFamily: MONO, fontSize: 13, letterSpacing: '.3em', color: ACCENT }}>// ADMIN</div>
      <h1 style={{ margin: 0, fontFamily: BRICOLAGE, fontWeight: 800, fontSize: 48, letterSpacing: '-.03em' }}>Owner sign-in</h1>
      <p style={{ margin: 0, color: INK_SOFT, maxWidth: 380 }}>Sign in with the DeepSpace account that owns this app to see its stats.</p>
      <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
        {button('github', 'Continue with GitHub')}
        {button('google', 'Continue with Google')}
      </div>
    </div>
  )
}

function Dashboard() {
  const [days, setDays] = useState(7)
  const [load, setLoad] = useState<Load>({ phase: 'loading' })
  const [optedOut, setOptedOut] = useState(isTrackingOptedOut())

  const fetchStats = useCallback(async () => {
    setLoad((l) => (l.phase === 'ready' ? l : { phase: 'loading' }))
    try {
      const token = await getAuthToken()
      const res = await fetch(`/api/admin/stats?days=${days}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      const body = (await res.json().catch(() => null)) as (AdminStats & { error?: string }) | null
      if (res.status === 401 || res.status === 403) return setLoad({ phase: 'denied', message: body?.error ?? 'Not allowed.' })
      if (!res.ok || !body) return setLoad({ phase: 'error', message: body?.error ?? `The stats request failed (${res.status}).` })
      setLoad({ phase: 'ready', stats: body })
    } catch {
      setLoad({ phase: 'error', message: 'Could not reach the server.' })
    }
  }, [days])

  useEffect(() => {
    void fetchStats()
  }, [fetchStats])

  // The first time the owner opens the dashboard on a browser, stop counting that browser.
  const isOwner = load.phase === 'ready'
  useEffect(() => {
    if (isOwner && localStorage.getItem('gw-admin-seen') !== '1') {
      localStorage.setItem('gw-admin-seen', '1')
      setTrackingOptOut(true)
      setOptedOut(true)
    }
  }, [isOwner])

  if (load.phase === 'denied') {
    return (
      <Centered>
        <h1 style={{ margin: 0, fontFamily: BRICOLAGE, fontSize: 40 }}>Owner only</h1>
        <p style={{ color: INK_SOFT }}>{load.message} This dashboard is tied to the app owner's DeepSpace account.</p>
        <button style={{ ...pill, background: 'transparent', color: INK, border: '1px solid rgba(234,255,208,.3)' }} onClick={() => signOut()}>
          Sign out
        </button>
      </Centered>
    )
  }
  if (load.phase === 'error') {
    return (
      <Centered>
        <p style={{ color: INK_SOFT }}>{load.message}</p>
        <button style={{ ...pill, background: ACCENT, color: '#04140d', border: 'none' }} onClick={() => fetchStats()}>
          Try again
        </button>
      </Centered>
    )
  }

  return (
    <div style={{ maxWidth: 1180, margin: '0 auto', padding: 'clamp(18px,4vw,40px)' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 24 }}>
        <div>
          <div style={{ fontFamily: MONO, fontSize: 12, letterSpacing: '.3em', color: ACCENT }}>// GITHUB WRAPPED · ADMIN</div>
          <h1 style={{ margin: '6px 0 0', fontFamily: BRICOLAGE, fontWeight: 800, fontSize: 'clamp(32px,5vw,48px)', letterSpacing: '-.03em' }}>How the app is doing</h1>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {RANGES.map(([d, label]) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              style={{ ...chip, background: d === days ? ACCENT : 'transparent', color: d === days ? '#04140d' : INK }}
            >
              {label}
            </button>
          ))}
          <button onClick={() => fetchStats()} style={{ ...chip, background: 'transparent', color: INK }}>
            Refresh
          </button>
        </div>
      </header>

      {load.phase === 'loading' ? <p style={{ color: INK_SOFT, fontFamily: MONO }}>loading stats…</p> : <Report stats={load.stats} />}

      <footer style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center', marginTop: 32, color: INK_SOFT, fontSize: 13 }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={optedOut}
            onChange={(e) => {
              setTrackingOptOut(e.target.checked)
              setOptedOut(e.target.checked)
            }}
          />
          Don't count my own visits from this browser
        </label>
        <button style={{ ...chip, background: 'transparent', color: INK }} onClick={() => signOut()}>
          Sign out
        </button>
      </footer>
    </div>
  )
}

function Report({ stats }: { stats: AdminStats }) {
  const t = stats.totals ?? {}
  const f = stats.funnel ?? {}
  const since = t.firstEventAt ? new Date(n(t.firstEventAt)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {n(t.views) === 0 && n(t.unfurls) === 0 ? (
        <div style={{ ...PANEL, color: INK_SOFT }}>No visits recorded in this range yet. Tracking starts with this release.</div>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12 }}>
        <Tile label="Visitors" value={fmt(t.visitors)} note={`${fmt(t.views)} page views`} />
        <Tile label="Stories wrapped" value={fmt(t.wraps)} note={`${fmt(t.wrappedUsers)} different GitHub users`} />
        <Tile label="Watched to the end" value={fmt(t.finishes)} note={`${pct(f.finished, f.wrapped)} of visitors who wrapped`} />
        <Tile label="Shares" value={fmt(t.shares)} note={`${fmt(f.shared)} visitors shared or saved`} />
        <Tile label="Link previews" value={fmt(t.unfurls)} note="crawlers fetching a shared story" />
        <Tile label="DeepSpace clicks" value={fmt(t.deepspaceClicks)} note={`${pct(t.deepspaceClicks, t.visitors)} of visitors`} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 12 }}>
        <Panel title="Visitors per day">
          <DailyBars rows={stats.daily} field="visitors" unit="visitors" days={stats.days} />
        </Panel>
        <Panel title="Stories wrapped per day">
          <DailyBars rows={stats.daily} field="wraps" unit="stories" days={stats.days} />
        </Panel>
      </div>

      <Panel title="Funnel" hint="Unique visitors at each step">
        <Funnel
          steps={[
            ['Visited', f.visited],
            ['Wrapped a story', f.wrapped],
            ['Pressed play', f.played],
            ['Reached the trophy card', f.finished],
            ['Shared or saved the card', f.shared],
          ]}
        />
      </Panel>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(340px,1fr))', gap: 12 }}>
        <Panel title="Where visitors came from" hint="utm_source, ?ref, or the referring site">
          <Table rows={stats.sources} cols={[['label', 'Source'], ['visitors', 'Visitors'], ['wrappers', 'Wrapped']]} />
        </Panel>
        <Panel title="Campaigns" hint="source / medium / campaign from UTM links">
          <Table rows={stats.campaigns} cols={[['label', 'Campaign'], ['visitors', 'Visitors'], ['wrappers', 'Wrapped']]} empty="No UTM-tagged visits yet. Use the launch links below." />
        </Panel>
        <Panel title="Referring sites">
          <Table rows={stats.referrers} cols={[['label', 'Site'], ['visitors', 'Visitors']]} />
        </Panel>
        <Panel title="Most wrapped GitHub users">
          <Table
            rows={stats.usernames}
            cols={[['label', 'User'], ['wraps', 'Views'], ['visitors', 'Visitors']]}
            link={(r) => `/${r.label}`}
          />
        </Panel>
        <Panel title="Countries">
          <Table rows={stats.countries} cols={[['label', 'Country'], ['visitors', 'Visitors']]} />
        </Panel>
        <Panel title="Devices">
          <Table rows={stats.devices} cols={[['label', 'Device'], ['visitors', 'Visitors']]} />
        </Panel>
        <Panel title="Button clicks">
          <Table rows={stats.clicks} cols={[['label', 'Button'], ['clicks', 'Clicks'], ['visitors', 'Visitors']]} />
        </Panel>
        <Panel title="Link previews by platform" hint="A crawler fetched a shared story's image">
          <Table rows={stats.unfurls} cols={[['label', 'Platform'], ['fetches', 'Fetches'], ['stories', 'Stories']]} />
        </Panel>
        <Panel title="Story loads by result" hint="200 ok · 404 no such user · 429 GitHub rate limit · 502 GitHub error">
          <Table rows={stats.wrapStatus} cols={[['label', 'Status'], ['wraps', 'Loads']]} />
        </Panel>
      </div>

      <Panel title="Recent activity">
        <Recent rows={stats.recent} />
      </Panel>

      <Panel title="Launch links" hint="Post these instead of the bare URL so each channel shows up under Campaigns">
        <LaunchLinks />
      </Panel>

      {since ? <p style={{ color: INK_SOFT, fontSize: 13, margin: 0 }}>Earliest event in this range: {since}.</p> : null}
    </div>
  )
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div style={PANEL}>
      <div style={{ fontFamily: MONO, fontSize: 11, letterSpacing: '.12em', color: INK_SOFT, textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontFamily: BRICOLAGE, fontWeight: 800, fontSize: 40, lineHeight: 1.1, marginTop: 6 }}>{value}</div>
      <div style={{ fontSize: 13, color: INK_SOFT, marginTop: 4 }}>{note}</div>
    </div>
  )
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section style={PANEL}>
      <h2 style={{ margin: 0, fontFamily: BRICOLAGE, fontWeight: 700, fontSize: 20 }}>{title}</h2>
      {hint ? <div style={{ fontSize: 12.5, color: INK_SOFT, marginTop: 2 }}>{hint}</div> : null}
      <div style={{ marginTop: 14 }}>{children}</div>
    </section>
  )
}

/** One bar per UTC day, zero-filled across the range; hover a day for its value. */
function DailyBars({ rows, field, unit, days }: { rows: Row[]; field: string; unit: string; days: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const series = useMemo(() => {
    const byDay = new Map(rows.map((r) => [String(r.day), n(r[field])]))
    const span = days > 0 ? Math.max(days, 1) : Math.max(1, Math.ceil((Date.now() - Date.parse(String(rows[0]?.day ?? new Date().toISOString().slice(0, 10)))) / 86_400_000) + 1)
    const out: Array<{ day: string; value: number }> = []
    for (let i = span - 1; i >= 0; i--) {
      const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
      out.push({ day, value: byDay.get(day) ?? 0 })
    }
    return out
  }, [rows, field, days])

  const max = Math.max(1, ...series.map((s) => s.value))
  const H = 140
  const shown = hover !== null ? series[hover] : series[series.length - 1]
  const label = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

  return (
    <div>
      <div style={{ fontFamily: MONO, fontSize: 12, color: INK_SOFT, height: 18 }}>
        {shown ? `${label(shown.day)} · ${shown.value.toLocaleString()} ${unit}` : ''}
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: H, marginTop: 6, borderBottom: '1px solid rgba(234,255,208,.2)' }} onMouseLeave={() => setHover(null)}>
        {series.map((s, i) => (
          <div
            key={s.day}
            onMouseEnter={() => setHover(i)}
            style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'flex-end', cursor: 'default' }}
            aria-label={`${label(s.day)}: ${s.value} ${unit}`}
          >
            <div
              style={{
                width: '100%',
                height: s.value > 0 ? Math.max(3, (s.value / max) * H) : 0,
                background: ACCENT,
                opacity: hover === null || hover === i ? 1 : 0.45,
                borderRadius: '4px 4px 0 0',
              }}
            />
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: MONO, fontSize: 11, color: INK_SOFT, marginTop: 6 }}>
        <span>{series[0] ? label(series[0].day) : ''}</span>
        <span>peak {max === 1 && series.every((s) => s.value === 0) ? 0 : max.toLocaleString()}</span>
        <span>{series.length ? label(series[series.length - 1].day) : ''}</span>
      </div>
    </div>
  )
}

function Funnel({ steps }: { steps: Array<[string, unknown]> }) {
  const top = Math.max(1, n(steps[0]?.[1]))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {steps.map(([label, value], i) => (
        <div key={label} style={{ display: 'grid', gridTemplateColumns: 'minmax(150px,220px) 1fr 90px', gap: 12, alignItems: 'center' }}>
          <div style={{ fontSize: 14 }}>{label}</div>
          <div style={{ height: 14, background: 'rgba(234,255,208,.08)', borderRadius: 4 }}>
            <div style={{ width: `${(n(value) / top) * 100}%`, height: '100%', background: ACCENT, borderRadius: 4 }} />
          </div>
          <div style={{ fontFamily: MONO, fontSize: 13, textAlign: 'right' }}>
            {fmt(value)} <span style={{ color: INK_SOFT }}>{i === 0 ? '' : pct(value, top)}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function Table({ rows, cols, empty = 'Nothing yet.', link }: { rows: Row[]; cols: Array<[string, string]>; empty?: string; link?: (r: Row) => string }) {
  if (!rows.length) return <div style={{ color: INK_SOFT, fontSize: 14 }}>{empty}</div>
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
      <thead>
        <tr>
          {cols.map(([key, label], i) => (
            <th key={key} style={{ textAlign: i === 0 ? 'left' : 'right', fontFamily: MONO, fontWeight: 500, fontSize: 11, letterSpacing: '.08em', color: INK_SOFT, paddingBottom: 6, textTransform: 'uppercase' }}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={ri} style={{ borderTop: '1px solid rgba(234,255,208,.08)' }}>
            {cols.map(([key], i) => (
              <td key={key} style={{ padding: '7px 0', textAlign: i === 0 ? 'left' : 'right', fontFamily: i === 0 ? SPACE : MONO, wordBreak: 'break-word' }}>
                {i === 0 && link ? (
                  <a href={link(r)} target="_blank" rel="noopener" style={{ color: INK }}>
                    {String(r[key] ?? '–')}
                  </a>
                ) : i === 0 ? (
                  String(r[key] ?? '–')
                ) : (
                  fmt(r[key])
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Recent({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div style={{ color: INK_SOFT, fontSize: 14 }}>Nothing yet.</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontFamily: MONO, fontSize: 12.5 }}>
      {rows.map((r, i) => {
        const detail = [r.username && `@${r.username}`, r.target, r.type === 'wrap' && r.status, r.type === 'view' && r.path, r.source && `from ${r.source}`]
          .filter(Boolean)
          .join(' · ')
        return (
          <div key={i} style={{ display: 'grid', gridTemplateColumns: '150px 70px 1fr 110px', gap: 10, color: INK, borderTop: '1px solid rgba(234,255,208,.06)', padding: '4px 0' }}>
            <span style={{ color: INK_SOFT }}>{new Date(n(r.ts)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            <span style={{ color: ACCENT }}>{r.type}</span>
            <span style={{ wordBreak: 'break-word' }}>{detail}</span>
            <span style={{ color: INK_SOFT, textAlign: 'right' }}>{[r.country, r.device].filter(Boolean).join(' ')}</span>
          </div>
        )
      })}
    </div>
  )
}

const LAUNCH_CHANNELS: Array<[string, string, string]> = [
  ['Reddit', 'reddit', 'social'],
  ['X / Twitter', 'x', 'social'],
  ['Hacker News', 'hackernews', 'social'],
  ['LinkedIn', 'linkedin', 'social'],
  ['Product Hunt', 'producthunt', 'launch'],
  ['dev.to', 'devto', 'article'],
  ['Discord', 'discord', 'community'],
]

function LaunchLinks() {
  const [campaign, setCampaign] = useState('launch_dec26')
  const [copied, setCopied] = useState<string | null>(null)
  const linkFor = (source: string, medium: string) =>
    `${location.origin}/?${new URLSearchParams({ utm_source: source, utm_medium: medium, utm_campaign: campaign || 'launch' })}`
  return (
    <div>
      <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14, marginBottom: 12 }}>
        Campaign name
        <input
          value={campaign}
          onChange={(e) => setCampaign(e.target.value.replace(/[^a-z0-9_-]/gi, '').toLowerCase())}
          style={{ background: 'rgba(234,255,208,.08)', border: '1px solid rgba(234,255,208,.2)', borderRadius: 8, color: INK, padding: '6px 10px', fontFamily: MONO }}
        />
      </label>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {LAUNCH_CHANNELS.map(([name, source, medium]) => {
          const url = linkFor(source, medium)
          return (
            <div key={source} style={{ display: 'grid', gridTemplateColumns: '110px 1fr 70px', gap: 10, alignItems: 'center' }}>
              <span style={{ fontSize: 14 }}>{name}</span>
              <code style={{ fontFamily: MONO, fontSize: 12, color: INK_SOFT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{url}</code>
              <button
                style={{ ...chip, padding: '5px 10px', background: copied === source ? ACCENT : 'transparent', color: copied === source ? '#04140d' : INK }}
                onClick={() => {
                  void navigator.clipboard.writeText(url)
                  setCopied(source)
                }}
              >
                {copied === source ? 'Copied' : 'Copy'}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
      {children}
    </div>
  )
}

const pill: CSSProperties = {
  fontFamily: MONO,
  fontWeight: 700,
  fontSize: 14,
  padding: '12px 22px',
  borderRadius: 999,
  textDecoration: 'none',
  cursor: 'pointer',
}

const chip: CSSProperties = {
  fontFamily: MONO,
  fontSize: 12.5,
  fontWeight: 600,
  padding: '7px 13px',
  borderRadius: 999,
  border: '1px solid rgba(234,255,208,.3)',
  cursor: 'pointer',
}
