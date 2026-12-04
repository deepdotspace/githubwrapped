/**
 * First-party analytics: one D1 table of events, written by POST /api/t (the
 * browser beacon) and by /api/og (link-preview crawlers), read by the owner-only
 * GET /api/admin/stats.
 *
 * A visitor is an anonymous random id the browser keeps in localStorage; no IP
 * or GitHub token is stored. Event types:
 *   view    a page load or client-side route change (path)
 *   wrap    a story load finished (username, status = HTTP status of /api/wrapped)
 *   play    the visitor pressed play on the intro
 *   finish  the visitor reached the trophy card
 *   click   a tracked button (target: share_x, share_native, save_image, replay, deepspace)
 *   unfurl  a crawler fetched a share image (target: which bot)
 */

export type AnalyticsDB = D1Database

export const CLIENT_EVENT_TYPES = ['view', 'wrap', 'play', 'finish', 'click'] as const
type EventType = (typeof CLIENT_EVENT_TYPES)[number] | 'unfurl'

export interface AnalyticsEvent {
  type: EventType
  vid?: string | null
  path?: string | null
  username?: string | null
  target?: string | null
  status?: number | null
  source?: string | null
  medium?: string | null
  campaign?: string | null
  referrer?: string | null
  country?: string | null
  device?: string | null
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    vid TEXT, path TEXT, username TEXT, target TEXT, status INTEGER,
    source TEXT, medium TEXT, campaign TEXT, referrer TEXT,
    country TEXT, device TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS events_type_ts ON events(type, ts)',
  'CREATE INDEX IF NOT EXISTS events_ts ON events(ts)',
]

let schemaReady: Promise<unknown> | null = null
function ensureSchema(db: AnalyticsDB): Promise<unknown> {
  schemaReady ??= db.batch(SCHEMA.map((sql) => db.prepare(sql))).catch((err) => {
    schemaReady = null
    throw err
  })
  return schemaReady
}

/** Trim a client-supplied string to a bounded, non-empty value or null. */
export function clip(v: unknown, max = 120): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim().slice(0, max)
  return s || null
}

export async function recordEvent(db: AnalyticsDB, e: AnalyticsEvent): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare(
      `INSERT INTO events (ts, type, vid, path, username, target, status, source, medium, campaign, referrer, country, device)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      Date.now(),
      e.type,
      e.vid ?? null,
      e.path ?? null,
      e.username ?? null,
      e.target ?? null,
      e.status ?? null,
      e.source ?? null,
      e.medium ?? null,
      e.campaign ?? null,
      e.referrer ?? null,
      e.country ?? null,
      e.device ?? null,
    )
    .run()
}

/** Which crawler fetched a share image, from its User-Agent (null = not a known previewer). */
export function unfurlBot(ua: string): string | null {
  // Order matters: Telegram's and iMessage's previewers also say "Twitterbot".
  const bots: Array<[RegExp, string]> = [
    [/TelegramBot/i, 'telegram'],
    [/facebookexternalhit.*Twitterbot/i, 'imessage'],
    [/Twitterbot/i, 'x'],
    [/facebookexternalhit|Facebot/i, 'facebook'],
    [/LinkedInBot/i, 'linkedin'],
    [/Slackbot/i, 'slack'],
    [/Discordbot/i, 'discord'],
    [/WhatsApp/i, 'whatsapp'],
    [/redditbot/i, 'reddit'],
    [/bot|crawler|spider|preview/i, 'other bot'],
  ]
  return bots.find(([re]) => re.test(ua))?.[1] ?? null
}

type Row = Record<string, string | number | null>

/** Everything the admin dashboard shows, for events newer than `days` days (0 = all time). */
export async function readStats(db: AnalyticsDB, days: number) {
  await ensureSchema(db)
  const since = days > 0 ? Date.now() - days * 86_400_000 : 0
  const q = (sql: string) => db.prepare(sql).bind(since)
  const all = (sql: string) => q(sql).all<Row>().then((r) => r.results)

  // "source" of a visitor is where their first tracked view in the window came from.
  const FIRST_TOUCH = `
    WITH first_view AS (
      SELECT vid, source, medium, campaign, referrer, country, device,
             ROW_NUMBER() OVER (PARTITION BY vid ORDER BY ts) AS n
      FROM events WHERE type = 'view' AND ts >= ?1 AND vid IS NOT NULL
    ),
    wrappers AS (SELECT DISTINCT vid FROM events WHERE type = 'wrap' AND status = 200 AND ts >= ?1)
  `

  const [totals, daily, funnel, sources, campaigns, referrers, countries, devices, usernames, clicks, unfurls, wrapStatus, recent] =
    await Promise.all([
      q(`SELECT
           COUNT(DISTINCT CASE WHEN type = 'view' THEN vid END) AS visitors,
           SUM(type = 'view') AS views,
           SUM(type = 'wrap' AND status = 200) AS wraps,
           COUNT(DISTINCT CASE WHEN type = 'wrap' AND status = 200 THEN lower(username) END) AS wrappedUsers,
           SUM(type = 'wrap' AND status <> 200) AS wrapErrors,
           SUM(type = 'finish') AS finishes,
           SUM(type = 'click' AND (target LIKE 'share_%' OR target = 'save_image')) AS shares,
           SUM(type = 'click' AND target = 'deepspace') AS deepspaceClicks,
           SUM(type = 'unfurl') AS unfurls,
           MIN(ts) AS firstEventAt
         FROM events WHERE ts >= ?1`).first<Row>(),
      all(`SELECT date(ts / 1000, 'unixepoch') AS day,
             COUNT(DISTINCT CASE WHEN type = 'view' THEN vid END) AS visitors,
             SUM(type = 'wrap' AND status = 200) AS wraps
           FROM events WHERE ts >= ?1 GROUP BY day ORDER BY day`),
      q(`SELECT
           COUNT(DISTINCT CASE WHEN type = 'view' THEN vid END) AS visited,
           COUNT(DISTINCT CASE WHEN type = 'wrap' AND status = 200 THEN vid END) AS wrapped,
           COUNT(DISTINCT CASE WHEN type = 'play' THEN vid END) AS played,
           COUNT(DISTINCT CASE WHEN type = 'finish' THEN vid END) AS finished,
           COUNT(DISTINCT CASE WHEN type = 'click' AND (target LIKE 'share_%' OR target = 'save_image') THEN vid END) AS shared
         FROM events WHERE ts >= ?1`).first<Row>(),
      all(`${FIRST_TOUCH}
           SELECT COALESCE(f.source, 'direct') AS label, COUNT(*) AS visitors, COUNT(w.vid) AS wrappers
           FROM first_view f LEFT JOIN wrappers w ON w.vid = f.vid
           WHERE f.n = 1 GROUP BY label ORDER BY visitors DESC LIMIT 20`),
      all(`${FIRST_TOUCH}
           SELECT COALESCE(f.source, '') || ' / ' || COALESCE(f.medium, '') || ' / ' || COALESCE(f.campaign, '') AS label,
                  COUNT(*) AS visitors, COUNT(w.vid) AS wrappers
           FROM first_view f LEFT JOIN wrappers w ON w.vid = f.vid
           WHERE f.n = 1 AND f.campaign IS NOT NULL GROUP BY label ORDER BY visitors DESC LIMIT 20`),
      all(`${FIRST_TOUCH}
           SELECT f.referrer AS label, COUNT(*) AS visitors
           FROM first_view f WHERE f.n = 1 AND f.referrer IS NOT NULL
           GROUP BY label ORDER BY visitors DESC LIMIT 15`),
      all(`${FIRST_TOUCH}
           SELECT COALESCE(f.country, '??') AS label, COUNT(*) AS visitors
           FROM first_view f WHERE f.n = 1 GROUP BY label ORDER BY visitors DESC LIMIT 15`),
      all(`${FIRST_TOUCH}
           SELECT COALESCE(f.device, 'unknown') AS label, COUNT(*) AS visitors
           FROM first_view f WHERE f.n = 1 GROUP BY label ORDER BY visitors DESC`),
      all(`SELECT lower(username) AS label, COUNT(*) AS wraps, COUNT(DISTINCT vid) AS visitors
           FROM events WHERE type = 'wrap' AND status = 200 AND ts >= ?1
           GROUP BY label ORDER BY wraps DESC LIMIT 25`),
      all(`SELECT target AS label, COUNT(*) AS clicks, COUNT(DISTINCT vid) AS visitors
           FROM events WHERE type = 'click' AND ts >= ?1 GROUP BY label ORDER BY clicks DESC`),
      all(`SELECT target AS label, COUNT(*) AS fetches, COUNT(DISTINCT lower(username)) AS stories
           FROM events WHERE type = 'unfurl' AND ts >= ?1 GROUP BY label ORDER BY fetches DESC`),
      all(`SELECT status AS label, COUNT(*) AS wraps FROM events
           WHERE type = 'wrap' AND ts >= ?1 GROUP BY status ORDER BY wraps DESC`),
      all(`SELECT ts, type, username, target, status, source, country, device, path
           FROM events WHERE ts >= ?1 ORDER BY ts DESC LIMIT 40`),
    ])

  return { days, totals, daily, funnel, sources, campaigns, referrers, countries, devices, usernames, clicks, unfurls, wrapStatus, recent }
}

export type AdminStats = Awaited<ReturnType<typeof readStats>>
