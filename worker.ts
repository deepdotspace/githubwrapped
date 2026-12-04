/**
 * App Worker — Hono-based Cloudflare Worker for DeepSpace apps.
 *
 * Each app owns its RecordRoom DOs. Schemas are baked in at deploy time.
 *
 * Handles:
 *   - WebSocket → app's own RecordRoom DO (real-time data)
 *   - Auth proxy → auth-worker (same-origin cookies)
 *   - Integration proxy → api-worker (LLM, search, etc.)
 *   - AI chat (Vercel AI SDK + DeepSpace proxy)
 *   - Server actions (app-defined, bypass user RBAC)
 *   - Scoped R2 file storage
 *   - HMAC-authenticated cron
 *   - Static asset serving with SPA fallback
 */

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { getCookie } from 'hono/cookie'
import {
  verifyJwt,
  apiWorkerFetch,
  platformWorkerFetch,
  authWorkerFetch,
  authenticatedRoomRequest,
  resolveAppRole as sdkResolveAppRole,
} from 'deepspace/worker'
import type { JwtVerifierConfig, VerifyResult } from 'deepspace/worker'

/**
 * Resolve a user's role from the app's canonical `users` collection.
 *
 * The SDK's resolveAppRole() addresses the RecordRoom as `app:${DEEPSPACE_APP_ID}`.
 * This app's room - the one that actually holds the `users` rows this reads - is
 * keyed `app:${APP_NAME}` (SCOPE_ID in src/constants.ts, what the client mounts
 * RecordScope on, and every server-side idFromName in this file). Re-keying the
 * room would orphan live data, so hand the SDK helper the name the room is
 * actually stored under. The role logic itself is the SDK's, unchanged.
 *
 * This deliberately shadows the import so no call site can reach the raw export:
 * a bare call reads an empty room and returns 'viewer' for everyone but the owner.
 */
function resolveAppRole(env: Env, userId: string) {
  return sdkResolveAppRole(
    {
      RECORD_ROOMS: env.RECORD_ROOMS,
      DEEPSPACE_APP_ID: env.APP_NAME,
      OWNER_USER_ID: env.OWNER_USER_ID,
    },
    userId,
  )
}
import { RecordRoom, YjsRoom, CanvasRoom, PresenceRoom, CronRoom, JobRoom } from 'deepspace/worker'
import type { Job, JobContext, ActionTools, ActionResult, DOManifest, DOBindings } from 'deepspace/worker'
import { actions } from './src/actions/index.js'
import { tasks as cronTasks, runTask as runCronTask } from './src/cron.js'
import { runJob } from './src/jobs.js'
import { schemas } from './src/schemas.js'
import { integrations } from './src/integrations.js'
import { registerAiChatRoutes } from './src/ai/chat-routes.js'
import { buildWrappedStats, isValidUsername } from './src/server/wrapped/aggregate.js'
import { isWrappedError, type WrappedStats, type WrappedError } from './src/lib/wrapped/types.js'
import { defaultWrappedYear } from './src/lib/wrapped/year.js'
import { CLIENT_EVENT_TYPES, clip, readStats, recordEvent, unfurlBot, type AnalyticsEvent } from './src/server/analytics.js'

// =============================================================================
// DO Manifest — declares all Durable Objects for dynamic deploy bindings
// =============================================================================

export const __DO_MANIFEST__ = [
  { binding: 'RECORD_ROOMS', className: 'AppRecordRoom', sqlite: true },
  { binding: 'YJS_ROOMS', className: 'AppYjsRoom', sqlite: true },
  { binding: 'CANVAS_ROOMS', className: 'AppCanvasRoom', sqlite: true },
  { binding: 'PRESENCE_ROOMS', className: 'AppPresenceRoom', sqlite: true },
  { binding: 'CRON_ROOMS', className: 'AppCronRoom', sqlite: true },
  { binding: 'JOB_ROOMS', className: 'AppJobRoom', sqlite: true },
] as const satisfies DOManifest

// =============================================================================
// Durable Objects — extend to customize behavior
// =============================================================================

export class AppRecordRoom extends RecordRoom<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, schemas, { ownerUserId: env.OWNER_USER_ID })
  }
}

export class AppYjsRoom extends YjsRoom<Env> {}
export class AppCanvasRoom extends CanvasRoom<Env> {}
export class AppPresenceRoom extends PresenceRoom<Env> {}

/**
 * AppCronRoom — runs scheduled tasks defined in src/cron.ts.
 *
 * Tasks are configured at construction time. The DO alarm fires at the
 * next interval / cron-expression match, calls `onTask(name)`, and
 * records the execution in its `cron_history` table. Admin clients can
 * watch via the `useCronMonitor('app:<APP_NAME>')` hook.
 */
export class AppCronRoom extends CronRoom<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, { tasks: cronTasks })
  }

  protected async onTask(taskName: string): Promise<void> {
    await runCronTask(taskName, this.env)
  }
}

/**
 * AppJobRoom — durable background-job queue defined in src/jobs.ts.
 *
 * Use this for any work that needs to outlive an HTTP response: AI
 * generation, exports, renders, scheduled side effects. The DO alarm
 * picks up queued jobs and calls `onJob(job, ctx)`; crashes mid-run are
 * recovered automatically. Clients enqueue and subscribe via the
 * `useJobs('app:<APP_NAME>')` hook; server-side code uses the
 * `enqueueJob` helper from 'deepspace/worker'.
 */
export class AppJobRoom extends JobRoom<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, {
      authorizeWrite: async (user) => {
        if (user.userId.startsWith('anon-')) return false
        const role = await resolveAppRole(env, user.userId)
        return role === 'member' || role === 'admin'
      },
    })
  }

  protected async onJob(job: Job, ctx: JobContext): Promise<unknown> {
    return await runJob(job, ctx, this.env)
  }
}

// =============================================================================
// Types
// =============================================================================

export interface Env extends DOBindings<typeof __DO_MANIFEST__> {
  ASSETS: Fetcher
  /**
   * Upstream platform-worker. In production this is a [[services]] binding;
   * in `deepspace dev` the binding is absent and the helper falls back to
   * `PLATFORM_WORKER_URL` (written into .dev.vars by the CLI).
   *
   * R2 lives on the platform side, not the app: the `/api/files/*` route
   * below proxies to platform-worker `/internal/files/*` which serves a
   * shared `APP_FILES` bucket scoped per-app via the `?scope=` query:
   *   - `?scope=app`  → apps/<APP_NAME>/…       (per-app shared)
   *   - `?scope=self` → apps/<APP_NAME>/users/<userId>/…  (per-user, default)
   *
   * Apps don't need a local R2 binding for the standard flow. If you need
   * a wholly separate bucket, add `[[r2_buckets]]` to wrangler.toml AND a
   * field here — but prefer the proxied path so the platform retains
   * unified moderation / quota / cleanup hooks.
   */
  PLATFORM_WORKER?: Fetcher
  PLATFORM_WORKER_URL?: string
  APP_IDENTITY_TOKEN: string
  /**
   * Upstream api-worker. Same pattern as PLATFORM_WORKER above —
   * binding in prod, URL fallback in dev.
   */
  API_WORKER?: Fetcher
  API_WORKER_URL?: string
  AUTH_JWT_PUBLIC_KEY: string
  AUTH_JWT_ISSUER: string
  AUTH_WORKER_URL: string
  APP_NAME: string
  DEEPSPACE_APP_ID: string
  OWNER_USER_ID: string
  /**
   * Long-lived JWT minted for the app owner at deploy time. Server-side
   * code (actions, cron, AI helpers) uses this to authenticate to the
   * api-worker for developer-billed calls — the owner is billed because
   * they are the JWT subject.
   */
  APP_OWNER_JWT: string
  /**
   * When set to "true", the app worker exposes /api/debug/* (set-role,
   * sql, query, records, status) by forwarding to the RecordRoom DO's
   * debug handler. Tests need this for role elevation and state cleanup.
   *
   * The CLI writes this to .dev.vars on `deepspace dev`/`deepspace test`
   * but never to production secrets, so deployed apps don't expose
   * debug routes by default.
   */
  ALLOW_DEBUG_ROUTES?: string
  /** First-party analytics events (src/server/analytics.ts). Provisioned by deploy via database_id = "auto". */
  ANALYTICS: D1Database
}

export type AppContext = { Bindings: Env }

// =============================================================================
// App
// =============================================================================

const app = new Hono<AppContext>()
app.use('/api/*', cors())

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function jwtConfig(env: Env): JwtVerifierConfig {
  return { publicKey: env.AUTH_JWT_PUBLIC_KEY, issuer: env.AUTH_JWT_ISSUER }
}

async function resolveAuth(req: Request, env: Env): Promise<VerifyResult | null> {
  const header = req.headers.get('Authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return null
  return (await verifyJwt(jwtConfig(env), token)).result
}

// ---------------------------------------------------------------------------
// Social OAuth redirect + code exchange
// ---------------------------------------------------------------------------

// The auth worker always returns to the app's origin, so a same-site path to
// land on afterwards (?next=/admin) rides along in a short-lived cookie.
const NEXT_COOKIE = 'gw_next'

function safeNextPath(raw: string | undefined | null): string | null {
  return raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\') ? raw : null
}

app.get('/api/auth/social-redirect', (c) => {
  const provider = c.req.query('provider')
  if (!provider) return c.json({ error: 'Missing provider' }, 400)

  const appOrigin = new URL(c.req.url).origin
  const authOrigin = new URL(c.env.AUTH_WORKER_URL).origin
  const next = safeNextPath(c.req.query('next'))

  const res = c.redirect(
    `${authOrigin}/login/social?provider=${encodeURIComponent(provider)}&returnTo=${encodeURIComponent(appOrigin)}`,
  )
  if (next) {
    res.headers.append('Set-Cookie', `${NEXT_COOKIE}=${encodeURIComponent(next)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`)
  }
  return res
})

app.get('/api/auth/oauth-complete', async (c) => {
  const code = c.req.query('code')
  const next = safeNextPath(getCookie(c, NEXT_COOKIE)) ?? ''
  const appOrigin = new URL(c.req.url).origin

  if (!code) return c.redirect(appOrigin + next)

  const res = await authWorkerFetch(c.env, '/api/auth/exchange-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })

  if (!res.ok) return c.redirect(appOrigin + next)
  const data = (await res.json()) as { sessionToken?: string }
  if (!data.sessionToken) return c.redirect(appOrigin + next)
  const sessionToken = data.sessionToken

  const headers = new Headers({ Location: appOrigin + next })
  headers.append(
    'Set-Cookie',
    `__Secure-better-auth.session_token=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`,
  )
  if (next) headers.append('Set-Cookie', `${NEXT_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`)
  return new Response(null, { status: 302, headers })
})

app.all('/api/auth/sign-out', async (c) => {
  try {
    await authWorkerFetch(c.env, '/api/auth/sign-out', {
      method: c.req.method,
      headers: c.req.raw.headers,
      body: c.req.method !== 'GET' && c.req.method !== 'HEAD' ? c.req.raw.body : undefined,
    })
  } catch {
    // Still expire the app-scoped cookie below. A network/auth-worker
    // failure must not leave the browser immediately signed back in.
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Set-Cookie': '__Secure-better-auth.session_token=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    },
  })
})

// ---------------------------------------------------------------------------
// Auth proxy → auth-worker (same-origin cookies)
// ---------------------------------------------------------------------------

app.all('/api/auth/*', async (c) => {
  const url = new URL(c.req.url)
  const res = await authWorkerFetch(c.env, url.pathname + url.search, {
    method: c.req.method,
    headers: c.req.raw.headers,
    body: c.req.method !== 'GET' && c.req.method !== 'HEAD' ? c.req.raw.body : undefined,
  })
  const headers = new Headers(res.headers)
  const setCookie = headers.get('set-cookie')
  if (setCookie) {
    headers.set('set-cookie', setCookie.replace(/;\s*Domain=[^;]*/gi, ''))
  }
  return new Response(res.body, { status: res.status, headers })
})

// ---------------------------------------------------------------------------
// Debug proxy → app's RecordRoom DO
//
// Forwards /api/debug/* (set-role, sql, query, records, user-role, status)
// to the DO's debug handler. The DO ships these endpoints unconditionally,
// so we gate the proxy on env.ALLOW_DEBUG_ROUTES === "true". The CLI
// writes that env var to the SDK-managed section of .dev.vars on
// `deepspace dev`/`deepspace test`, which is stripped on deploy —
// production apps return 404 here by default.
//
// To opt /api/debug/* INTO production (admin scripts, one-off cleanup,
// staging environments), set `ALLOW_DEBUG_ROUTES=true` in the USER
// section of .dev.vars (below the `# --- not managed by the SDK ---`
// divider). The CLI ships user-section values as secret_text bindings,
// so it lands in env.ALLOW_DEBUG_ROUTES on the deployed worker.
// The DO's debug handler has NO auth — anyone who can reach this route
// can read and mutate any record. Turn this on deliberately.
// ---------------------------------------------------------------------------

app.all('/api/debug/*', async (c) => {
  if (c.env.ALLOW_DEBUG_ROUTES !== 'true') {
    return c.notFound()
  }
  const stub = c.env.RECORD_ROOMS.get(c.env.RECORD_ROOMS.idFromName(`app:${c.env.APP_NAME}`))
  // Forward verbatim, preserving method, headers, body, and the full URL
  // (the DO's debug handler dispatches on url.pathname).
  return stub.fetch(c.req.raw)
})

// ---------------------------------------------------------------------------
// Integrations proxy → api-worker
// ---------------------------------------------------------------------------

app.get('/api/integrations', async (c) => {
  try {
    const res = await apiWorkerFetch(c.env, '/api/integrations')
    return new Response(res.body, { status: res.status, headers: res.headers })
  } catch {
    return c.json({ error: 'Failed to fetch integration catalog' }, 502)
  }
})

// OAuth: per-user connection status. Always user-billed — must forward caller's JWT.
app.get('/api/integrations/status', async (c) => {
  const auth = await resolveAuth(c.req.raw, c.env)
  if (!auth) return c.json({ error: 'Sign in required' }, 401)
  const token = c.req.header('Authorization')?.slice(7)
  try {
    const res = await apiWorkerFetch(c.env, '/api/integrations/status', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    return new Response(res.body, { status: res.status, headers: res.headers })
  } catch {
    return c.json({ error: 'Status proxy failed' }, 502)
  }
})

// OAuth: disconnect a provider for the calling user. Always user-billed.
app.delete('/api/integrations/oauth/:provider/disconnect', async (c) => {
  const auth = await resolveAuth(c.req.raw, c.env)
  if (!auth) return c.json({ error: 'Sign in required' }, 401)
  const token = c.req.header('Authorization')?.slice(7)
  const provider = c.req.param('provider')
  try {
    const res = await apiWorkerFetch(
      c.env,
      `/api/integrations/oauth/${encodeURIComponent(provider)}/disconnect`,
      {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
    )
    return new Response(res.body, { status: res.status, headers: res.headers })
  } catch {
    return c.json({ error: 'Disconnect proxy failed' }, 502)
  }
})

app.all('/api/integrations/:name/:endpoint', async (c) => {
  const integrationName = c.req.param('name')
  const billingMode = integrations[integrationName]?.billing ?? 'developer'

  const auth = await resolveAuth(c.req.raw, c.env)
  if (!auth && billingMode === 'user') {
    return c.json({ error: 'Sign in required for this integration' }, 401)
  }

  const target = `/api/integrations/${integrationName}/${c.req.param('endpoint')}`

  const headers: Record<string, string> = {
    'Content-Type': c.req.header('Content-Type') ?? 'application/json',
  }

  // Pick the JWT whose subject is the user we want billed:
  //   - developer-billed → the app owner (via APP_OWNER_JWT)
  //   - user-billed      → the caller (forward their Bearer token)
  // The api-worker bills the JWT subject; it does not accept any
  // client-supplied billing override.
  if (billingMode === 'developer') {
    headers['Authorization'] = `Bearer ${c.env.APP_OWNER_JWT}`
  } else {
    const token = c.req.header('Authorization')?.slice(7)
    if (token) headers['Authorization'] = `Bearer ${token}`
  }

  const hasBody = c.req.method !== 'GET' && c.req.method !== 'HEAD'
  const body = hasBody ? await c.req.text() : undefined

  try {
    const res = await apiWorkerFetch(c.env, target, {
      method: c.req.method,
      headers,
      body,
    })
    return new Response(res.body, { status: res.status, headers: res.headers })
  } catch {
    return c.json({ error: 'Integration proxy failed' }, 502)
  }
})

// ---------------------------------------------------------------------------
// WebSocket routes
// ---------------------------------------------------------------------------

// The DO reads identity off verified `x-user-*` headers on the request it
// receives. `authenticatedRoomRequest` is what puts them there: it strips
// every client-supplied identity input first — the `token` query param, the
// legacy identity query params, and any inbound `x-user-*` headers — so
// neither channel can be spoofed, then sets only what the JWT proved.
// Three states: no token = anonymous (the SDK's allowAnonymous flow),
// invalid token = 401, valid token = JWT identity.
//
// `extraIdentity` may only supply `role`; name / email / avatar come from the
// verified claims and cannot be overridden per route.
function wsRoute(
  doNamespace: (env: Env) => DurableObjectNamespace,
  extraIdentity?: (
    auth: VerifyResult,
    env: Env,
  ) => { role?: string } | Promise<{ role?: string }>,
) {
  return async (c: any) => {
    const id = c.req.param('roomId') ?? c.req.param('docId') ?? c.req.param('scopeId')
    if (!id) return new Response('Not found', { status: 404 })
    const token = new URL(c.req.url).searchParams.get('token')

    let auth: VerifyResult | null = null
    if (token) {
      auth = (await verifyJwt(jwtConfig(c.env), token)).result
      if (!auth) return new Response('Unauthorized', { status: 401 })
    }

    const roomRequest = authenticatedRoomRequest(
      c.req.raw,
      auth,
      auth ? await extraIdentity?.(auth, c.env) : undefined,
    )

    const ns = doNamespace(c.env)
    const stub = ns.get(ns.idFromName(id))
    return stub.fetch(roomRequest)
  }
}

app.get(
  '/ws/:roomId',
  wsRoute((env) => env.RECORD_ROOMS),
)

type DocsYjsRole = 'admin' | 'member' | 'viewer'

interface DocumentRecordForAccess {
  ownerId?: string
  collaborators?: string
  editors?: string
}

type DocumentAccessLookup =
  | { kind: 'found'; doc: DocumentRecordForAccess }
  | { kind: 'not-docs-room' }
  | { kind: 'error' }

function parseAccessList(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

async function getDocumentForAccess(
  env: Env,
  docId: string,
): Promise<DocumentAccessLookup> {
  const stub = env.RECORD_ROOMS.get(env.RECORD_ROOMS.idFromName(`app:${env.APP_NAME}`))
  try {
    const res = await stub.fetch(
      new Request('https://internal/api/tools/execute', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': env.OWNER_USER_ID,
          'X-App-Action': 'true',
        },
        body: JSON.stringify({
          tool: 'records.get',
          params: { collection: 'documents', recordId: docId },
        }),
      }),
    )
    const json = (await res.json()) as {
      success?: boolean
      error?: string
      data?: { record?: { data?: DocumentRecordForAccess } }
    }
    if (json.success && json.data?.record?.data) {
      return { kind: 'found', doc: json.data.record.data }
    }
    if (
      json.error === 'Record not found' ||
      json.error?.startsWith('Schema not registered for collection: documents')
    ) {
      return { kind: 'not-docs-room' }
    }
    return { kind: 'error' }
  } catch {
    return { kind: 'error' }
  }
}

async function resolveDocsYjsRole(
  env: Env,
  docId: string,
  userId: string,
): Promise<DocsYjsRole | null> {
  const lookup = await getDocumentForAccess(env, docId)
  if (lookup.kind === 'not-docs-room') return 'member'
  if (lookup.kind === 'error') return null
  const { doc } = lookup
  if (doc.ownerId === userId || userId === env.OWNER_USER_ID) return 'admin'

  const editors = parseAccessList(doc.editors)
  if (editors.includes(userId)) return 'member'

  const collaborators = parseAccessList(doc.collaborators)
  if (collaborators.includes(userId)) return 'viewer'

  return null
}

// Bypasses `wsRoute` because the role is per-document, not per-app: it comes
// from the `documents` record's owner / editors / collaborators lists, and a
// user with no entry is refused outright rather than downgraded.
app.get('/ws/yjs/:docId', async (c) => {
  const docId = c.req.param('docId')
  const token = new URL(c.req.url).searchParams.get('token')
  const auth = token ? (await verifyJwt(jwtConfig(c.env), token)).result : null
  if (!auth) return new Response('Unauthorized', { status: 401 })

  const role = await resolveDocsYjsRole(c.env, docId, auth.userId)
  if (!role) return new Response('Forbidden', { status: 403 })

  const roomRequest = authenticatedRoomRequest(c.req.raw, auth, { role })

  const stub = c.env.YJS_ROOMS.get(c.env.YJS_ROOMS.idFromName(docId))
  return stub.fetch(roomRequest)
})

app.get(
  '/ws/canvas/:docId',
  wsRoute(
    (env) => env.CANVAS_ROOMS,
    // The user's real app role, read from the canonical users collection.
    // A constant 'member' here would hand every signed-in connection write
    // access regardless of what the app actually granted them.
    async (auth, env) => ({ role: await resolveAppRole(env, auth.userId) }),
  ),
)

// Presence carries no extra identity: name and avatar are set from the
// verified JWT claims by `authenticatedRoomRequest`, and email / avatar were
// dropped from the presence peer shape entirely.
app.get('/ws/presence/:scopeId', wsRoute((env) => env.PRESENCE_ROOMS))

app.get(
  '/ws/cron/:roomId',
  wsRoute(
    (env) => env.CRON_ROOMS,
    // Write access (trigger / pause / resume) follows the user's real app
    // role. Anonymous connections carry no role and become viewers, which
    // CronRoom enforces as read-only. Apps that want stricter access (e.g.
    // owner-only) should replace this with an inline handler that resolves
    // role from app state — see the /ws/yjs route for the pattern.
    async (auth, env) => ({ role: await resolveAppRole(env, auth.userId) }),
  ),
)

app.get(
  '/ws/jobs/:roomId',
  wsRoute((env) => env.JOB_ROOMS),
)

// ---------------------------------------------------------------------------
// Server actions
// ---------------------------------------------------------------------------

app.post('/api/actions/:name', async (c) => {
  const auth = await resolveAuth(c.req.raw, c.env)
  if (!auth) return c.json({ error: 'Unauthorized' }, 401)
  const name = c.req.param('name')
  const action = actions[name]
  if (!action) return c.json({ error: 'Action not found' }, 404)
  const params = await c.req.json<Record<string, unknown>>()
  const callerJwt = c.req.header('Authorization')!.slice(7)
  const tools = createActionTools(c.env, auth.userId, callerJwt)
  const result = await action({ userId: auth.userId, params, tools, env: c.env, callerJwt })
  return c.json(result as unknown as Record<string, unknown>)
})

// ---------------------------------------------------------------------------
// AI chat — multi-turn tool-use via Vercel AI SDK + DeepSpace proxy
// ---------------------------------------------------------------------------

// Routes implementation lives in `src/ai/chat-routes.ts` to keep this file
// focused on app-level wiring. `resolveAuth` is passed in to avoid a runtime
// circular import (chat-routes imports `Env`/`AppContext` as types only).
registerAiChatRoutes(app, resolveAuth)

// ---------------------------------------------------------------------------
// Scoped R2 files → platform-worker
//
// The app has no local R2 binding by design; the platform-worker holds a
// shared `APP_FILES` bucket and scopes keys per-app via the `?scope=`
// query string:
//
//   POST   /api/files/upload?scope=app    → uploads under apps/<APP_NAME>/
//   POST   /api/files/upload              → uploads under apps/<APP_NAME>/users/<userId>/
//   GET    /api/files                     → list (same scoping)
//   GET    /api/files/<key>               → public read (no auth)
//   DELETE /api/files/<key>               → delete (auth required, scope-checked)
//
// Use `?scope=app` for content that belongs to the app as a whole (library
// preview images, AI-generated assets, etc.). Use the default user scope
// for per-user uploads (avatars, project assets). All write paths require
// a signed user JWT; reads are public.
// ---------------------------------------------------------------------------

app.all('/api/files/*', async (c) => {
  const auth = await resolveAuth(c.req.raw, c.env)
  const userId = auth?.userId ?? null

  const url = new URL(c.req.url)
  const platformUrl = new URL(c.req.url)
  platformUrl.pathname = url.pathname.replace('/api/files', '/internal/files')

  const headers = new Headers(c.req.raw.headers)
  // Strip any caller-supplied identity before re-asserting from the verified
  // JWT. platform-worker trusts `x-user-id` (gated by the HMAC'd app-identity
  // token) to scope `?scope=self` keys, so leaking a spoofed header here would
  // let an unauthenticated browser read another user's files.
  headers.delete('x-user-id')
  headers.set('x-app-identity-token', c.env.APP_IDENTITY_TOKEN)
  headers.set('x-app-id', c.env.DEEPSPACE_APP_ID)
  if (userId) headers.set('x-user-id', userId)

  const resp = await platformWorkerFetch(
    c.env,
    new Request(platformUrl.toString(), {
      method: c.req.method,
      headers,
      body: c.req.raw.body,
    }),
  )

  // Rewrite URLs in JSON responses to use the app's origin
  const contentType = resp.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const body = (await resp.json()) as Record<string, unknown>
    const rewriteUrl = (u: string) => u.replace(/^https?:\/\/[^/]+/, url.origin)
    if (typeof body.url === 'string') body.url = rewriteUrl(body.url)
    if (Array.isArray(body.files)) {
      for (const f of body.files as Array<Record<string, unknown>>) {
        if (typeof f.url === 'string') f.url = rewriteUrl(f.url)
      }
    }
    return c.json(body, resp.status as any)
  }

  return new Response(resp.body, { status: resp.status, headers: resp.headers })
})

// ---------------------------------------------------------------------------
// /_deepspace/* — same-origin proxy to api-worker for authenticated SDK
// hooks. Attaches APP_IDENTITY_TOKEN + DEEPSPACE_APP_ID so the browser never sees
// the platform secret. Every request requires a signed user JWT.
//
// SECURITY: exact (method, path) allowlist — not a prefix match. A prefix
// match leaks deploy/CLI surfaces like POST /api/subscriptions/sync into the
// browser context, where an XSS or compromised user session can become a
// confused deputy. Adding a new browser hook in the SDK requires explicitly
// extending the BROWSER_PROXY_ROUTES tuple below.
// ---------------------------------------------------------------------------

interface ProxyRoute {
  method: string
  path: string
}

const BROWSER_PROXY_ROUTES: ReadonlyArray<ProxyRoute> = [
  // useSubscription — read state, subscribe, manage billing.
  { method: 'GET',  path: '/_deepspace/subscriptions/me' },
  { method: 'POST', path: '/_deepspace/subscriptions/checkout' },
  { method: 'POST', path: '/_deepspace/subscriptions/portal' },
  // useCheckout (one-time charges)
  { method: 'POST', path: '/_deepspace/charges/create' },
  { method: 'GET',  path: '/_deepspace/charges/me' },
]

app.all('/_deepspace/*', async (c) => {
  const url = new URL(c.req.url)
  const method = c.req.method
  const route = BROWSER_PROXY_ROUTES.find(
    (r) => r.method === method && r.path === url.pathname,
  )
  if (!route) {
    return c.json({ error: 'not_found' }, 404)
  }

  const auth = await resolveAuth(c.req.raw, c.env)
  if (!auth?.userId) return c.json({ error: 'unauthorized' }, 401)

  // Always overwrite caller input with this worker's immutable app id.
  const forwardedParams = new URLSearchParams(url.search)
  forwardedParams.set('appId', c.env.DEEPSPACE_APP_ID)
  const queryString = forwardedParams.toString()
  const apiPath =
    url.pathname.replace('/_deepspace/', '/api/') + (queryString ? `?${queryString}` : '')

  const headers = new Headers(c.req.raw.headers)
  headers.delete('x-user-id')
  headers.set('x-app-identity-token', c.env.APP_IDENTITY_TOKEN)
  headers.set('x-app-id', c.env.DEEPSPACE_APP_ID)
  headers.set('x-user-id', auth.userId)

  return apiWorkerFetch(c.env, apiPath, {
    method,
    headers,
    body: ['GET', 'HEAD'].includes(method) ? undefined : c.req.raw.body,
  })
})

// ---------------------------------------------------------------------------
// GitHub Wrapped: data layer + share card (tokenless, idempotent, cached)
//
// Both routes share one KV cache keyed by username:year (6 hours), so repeat
// views never re-hit GitHub.
// Every number in the payload traces to real GitHub data (see
// docs/founder/data-plan.md); there is no random or invented stat.
// ---------------------------------------------------------------------------

function resolveWrappedYear(c: { req: { query: (k: string) => string | undefined } }): number {
  const now = new Date().getUTCFullYear()
  const raw = c.req.query('year')
  const parsed = raw && /^\d{4}$/.test(raw) ? parseInt(raw, 10) : undefined
  // Clamp to GitHub's lifetime (launched 2008) .. current year. Out-of-range
  // years always return an empty graph and would otherwise each be a distinct
  // cache key, letting one known username force unlimited cold (billed) rebuilds.
  return parsed !== undefined && parsed >= 2008 && parsed <= now ? parsed : defaultWrappedYear()
}

/** Just the bits of the Hono context the wrapped helpers touch. */
type WrappedCtx = {
  env: Env
  req: { header(name: string): string | undefined }
  executionCtx: { waitUntil(p: Promise<unknown>): void }
}

/** Minimal KV shape (avoids a hard dep on @cloudflare/workers-types). */
type RateKV = {
  get(key: string): Promise<string | null>
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>
}

/**
 * Per-IP cap on the anonymous, owner-billed routes (abuse guard for the GitHub
 * integration spend). Generous enough that real users never hit it; single-IP
 * enumeration bots do. Fails OPEN when RATE_KV is not provisioned (or on any KV
 * error), so it can never block a deploy.
 */
const RATE_LIMIT_PER_MIN = 40

async function rateLimited(c: WrappedCtx, bucket = 'rl', limit = RATE_LIMIT_PER_MIN): Promise<boolean> {
  // Fails OPEN on ANY error (missing binding, KV failure, no executionCtx, etc.)
  // so the rate limiter can never turn into a 500 on the billed routes.
  try {
    const kv = (c.env as unknown as Record<string, unknown>).RATE_KV as RateKV | undefined
    if (!kv) return false
    const ip = c.req.header('CF-Connecting-IP') || c.req.header('x-forwarded-for') || ''
    if (!ip) return false
    const key = `${bucket}:${ip}:${Math.floor(Date.now() / 60000)}`
    const count = parseInt((await kv.get(key)) ?? '0', 10) || 0
    if (count >= limit) return true
    try {
      c.executionCtx.waitUntil(kv.put(key, String(count + 1), { expirationTtl: 120 }).catch(() => {}))
    } catch {
      // no executionCtx available — best-effort fire-and-forget instead
      void kv.put(key, String(count + 1), { expirationTtl: 120 }).catch(() => {})
    }
    return false
  } catch {
    return false
  }
}

/**
 * Build + cache WrappedStats, SHARED by /api/wrapped and /api/og so one cold
 * share (a crawler fetches the OG image, the human opens the page) bills GitHub
 * once instead of twice. Errors are never cached.
 */
async function getCachedStats(
  c: WrappedCtx,
  username: string,
  year: number,
): Promise<WrappedStats | WrappedError> {
  // Cache in KV — Workers-for-Platforms does not permit `caches.default`. KV is
  // global, so it dedups the billed GitHub calls across colos. Best-effort: any
  // KV error just falls through to a rebuild.
  const kv = (c.env as unknown as Record<string, unknown>).RATE_KV as RateKV | undefined
  const key = `stats:v2:${username.toLowerCase()}:${year}`
  if (kv) {
    try {
      const hit = await kv.get(key)
      if (hit) return JSON.parse(hit) as WrappedStats
    } catch {
      // fall through to rebuild
    }
  }
  const result = await buildWrappedStats(c.env, username, year)
  if (!isWrappedError(result) && kv) {
    const payload = JSON.stringify(result)
    try {
      c.executionCtx.waitUntil(kv.put(key, payload, { expirationTtl: 21600 }).catch(() => {}))
    } catch {
      void kv.put(key, payload, { expirationTtl: 21600 }).catch(() => {})
    }
  }
  return result
}

app.get('/api/wrapped/:username', async (c) => {
  if (await rateLimited(c)) {
    return c.json({ error: 'Too many requests. Give it a minute.', code: 'RATE_LIMITED' }, 429)
  }
  const username = c.req.param('username')
  const year = resolveWrappedYear(c)

  const result = await getCachedStats(c, username, year)
  if (isWrappedError(result)) {
    const status =
      result.code === 'NOT_FOUND' ? 404 : result.code === 'BAD_INPUT' ? 400 : result.code === 'RATE_LIMITED' ? 429 : 502
    return c.json(result, status)
  }

  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=21600' },
  })
})

app.get('/api/og/:username', async (c) => {
  if (await rateLimited(c)) {
    return c.json({ error: 'Too many requests. Give it a minute.', code: 'RATE_LIMITED' }, 429)
  }
  const username = c.req.param('username')

  if (!isValidUsername(username)) {
    return c.json({ error: 'Invalid GitHub username.', code: 'BAD_INPUT' }, 400)
  }

  const bot = unfurlBot(c.req.header('User-Agent') ?? '')
  if (bot) {
    record(c, { type: 'unfurl', username, target: bot, country: countryOf(c.req.raw) })
  }

  // Open Graph image. v1 ships the user's GitHub avatar as a no-wasm fallback:
  // the personalized Satori trophy card is deferred because workers-og's wasm
  // does not bundle on the DeepSpace deploy pipeline (see docs/founder/sdk-issues.md).
  // The full trophy card still renders in-app (DOM/CSS) on the final story section.
  const avatarRes = await fetch(`https://github.com/${encodeURIComponent(username)}.png?size=600`, {
    headers: { 'User-Agent': 'GitHubWrapped/1.0' },
  })
  if (!avatarRes.ok || !avatarRes.body) {
    return c.json({ error: 'No image for that user.', code: 'NOT_FOUND' }, 404)
  }
  const response = new Response(avatarRes.body, {
    status: 200,
    headers: {
      'Content-Type': avatarRes.headers.get('content-type') ?? 'image/png',
      'Cache-Control': 'public, max-age=86400',
    },
  })
  return response
})

// ---------------------------------------------------------------------------
// Analytics: browser beacon in, owner-only stats out (src/server/analytics.ts)
// ---------------------------------------------------------------------------

function countryOf(req: Request): string | null {
  return clip((req as unknown as { cf?: { country?: string } }).cf?.country, 2)
}

/** Fire-and-forget write; analytics must never slow down or break a response. */
function record(c: WrappedCtx, event: AnalyticsEvent) {
  const write = recordEvent(c.env.ANALYTICS, event).catch((err) => console.error('analytics write failed', err))
  try {
    c.executionCtx.waitUntil(write)
  } catch {
    void write
  }
}

app.post('/api/t', async (c) => {
  if (await rateLimited(c, 't', 120)) return c.body(null, 204)
  let body: Record<string, unknown>
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Expected JSON.' }, 400)
  }
  const type = body.type as AnalyticsEvent['type']
  if (!(CLIENT_EVENT_TYPES as readonly string[]).includes(type)) {
    return c.json({ error: 'Unknown event type.' }, 400)
  }
  record(c, {
    type,
    vid: clip(body.vid, 40),
    path: clip(body.path, 200),
    username: clip(body.username, 39),
    target: clip(body.target, 40),
    status: typeof body.status === 'number' ? body.status : null,
    source: clip(body.source, 60)?.toLowerCase(),
    medium: clip(body.medium, 60)?.toLowerCase(),
    campaign: clip(body.campaign, 80)?.toLowerCase(),
    referrer: clip(body.referrer, 120),
    device: clip(body.device, 10),
    country: countryOf(c.req.raw),
  })
  return c.body(null, 204)
})

app.get('/api/admin/stats', async (c) => {
  const auth = await resolveAuth(c.req.raw, c.env)
  if (!auth) return c.json({ error: 'Sign in first.' }, 401)
  if (auth.userId !== c.env.OWNER_USER_ID) return c.json({ error: 'Only the app owner can see this.' }, 403)
  const days = Math.max(0, Math.min(3650, parseInt(c.req.query('days') ?? '30', 10) || 0))
  return c.json(await readStats(c.env.ANALYTICS, days), 200, { 'Cache-Control': 'no-store' })
})

// ---------------------------------------------------------------------------
// Static assets (SPA fallback) + per-user Open Graph meta
//
// A bare single-segment path that looks like a GitHub username (e.g. /torvalds)
// is an SPA route; we serve index.html but inject per-user og:/twitter: tags via
// HTMLRewriter so shared links unfurl with the user's trophy card. Humans still
// get the SPA; only the <head> meta differs.
// ---------------------------------------------------------------------------

const RESERVED_PATHS = new Set([
  'admin',
  'home',
  'settings',
  'api-status',
  'login',
  'logout',
  'about',
  'privacy',
  'terms',
  'index.html',
  'favicon.ico',
  'robots.txt',
  'assets',
  'manifest.webmanifest',
])

function usernameFromPath(pathname: string): string | null {
  const seg = decodeURIComponent(pathname.replace(/^\/+/, '').replace(/\/+$/, ''))
  if (!seg || seg.includes('/') || seg.includes('.')) return null
  if (RESERVED_PATHS.has(seg.toLowerCase())) return null
  return isValidUsername(seg) ? seg : null
}

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function injectOgMeta(res: Response, username: string, origin: string): Response {
  const year = defaultWrappedYear()
  const title = `${username} on GitHub Wrapped ${year}`
  const desc = `See ${username}'s year in code: contributions, streaks, top languages, and their developer archetype.`
  const image = `${origin}/api/og/${encodeURIComponent(username)}`
  const pageUrl = `${origin}/${encodeURIComponent(username)}`
  const tags =
    `<meta property="og:title" content="${escapeAttr(title)}">` +
    `<meta property="og:description" content="${escapeAttr(desc)}">` +
    `<meta property="og:image" content="${escapeAttr(image)}">` +
    `<meta property="og:type" content="website">` +
    `<meta property="og:url" content="${escapeAttr(pageUrl)}">` +
    `<meta name="twitter:card" content="summary_large_image">` +
    `<meta name="twitter:title" content="${escapeAttr(title)}">` +
    `<meta name="twitter:description" content="${escapeAttr(desc)}">` +
    `<meta name="twitter:image" content="${escapeAttr(image)}">`

  return new HTMLRewriter()
    // Drop the static generic og:/twitter: meta before adding the per-user set.
    // index.html ships a default card (og-default.png) so that links unfurl at
    // all when this branch does not run. When it does run, appending on top
    // would leave two of every property, and crawlers that take the first
    // occurrence would keep showing the generic card - the per-user tags would
    // be inert. HTMLRewriter streams in document order: these meta elements sit
    // inside <head> and are removed as they are encountered, while append()
    // inserts at </head>, so the removals always land first.
    .on('meta[property^="og:"], meta[name^="twitter:"]', {
      element(el) {
        el.remove()
      },
    })
    .on('head', {
      element(el) {
        el.append(tags, { html: true })
      },
    })
    .transform(res)
}

app.get('*', async (c) => {
  const url = new URL(c.req.url)

  // A single-segment username route (e.g. /torvalds) is an SPA route, not an
  // asset. Serve index.html with per-user OG meta injected so shared links
  // unfurl with the trophy card. Humans still get the full SPA underneath.
  // This is checked before the asset fetch so it is robust whether the assets
  // binding returns 404 or already SPA-rewrites unmatched paths to index.html.
  const username = usernameFromPath(url.pathname)
  if (username) {
    const indexReq = new Request(new URL('/', url).toString(), c.req.raw)
    const indexRes = await c.env.ASSETS.fetch(indexReq)
    const ct = indexRes.headers.get('content-type') ?? ''
    if (ct.includes('text/html')) {
      const out = injectOgMeta(indexRes, username, url.origin)
      try {
        out.headers.set('x-wrapped-og', 'injected')
      } catch {
        /* immutable headers in some runtimes; ignore */
      }
      return out
    }
    return indexRes
  }

  const assetRes = await c.env.ASSETS.fetch(c.req.raw)
  if (assetRes.status !== 404) return assetRes

  // A FILE, not a client route: a miss must 404. Returning the shell here
  // is HTML parsed as JavaScript, which is a blank page.
  if (url.pathname.slice(url.pathname.lastIndexOf('/') + 1).includes('.')) {
    return c.json({ error: 'not_found' }, 404)
  }

  // 404 from assets -> SPA fallback to index.html.
  const indexReq = new Request(new URL('/', url).toString(), c.req.raw)
  return c.env.ASSETS.fetch(indexReq)
})

// =============================================================================
// Action Tools — route to app's own RecordRoom DO
// =============================================================================

function createActionTools(env: Env, userId: string, callerJwt: string): ActionTools {
  const stub = env.RECORD_ROOMS.get(env.RECORD_ROOMS.idFromName(`app:${env.APP_NAME}`))

  // Internal helper — DO returns `ActionResult<unknown>`. Callers below
  // cast to the precisely-typed result for each operation. The cast is
  // safe because the wire shape is set by the SDK's tools-api handler.
  async function execTool<TData>(
    tool: string,
    params: Record<string, unknown>,
  ): Promise<ActionResult<TData>> {
    const res = await stub.fetch(new Request('https://internal/api/tools/execute', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-User-Id': userId,
        'X-App-Action': 'true',
      },
      body: JSON.stringify({ tool, params }),
    }))
    return res.json() as Promise<ActionResult<TData>>
  }

  async function callIntegration<T>(
    endpoint: string,
    data?: unknown,
  ): Promise<ActionResult<T>> {
    const integrationName = endpoint.split('/')[0]
    const billingMode = integrations[integrationName]?.billing ?? 'developer'

    // Use the owner JWT for developer-billed calls, the caller's JWT otherwise.
    // The api-worker bills the JWT subject — no client-supplied override.
    const jwt = billingMode === 'developer' ? env.APP_OWNER_JWT : callerJwt

    const res = await apiWorkerFetch(env, `/api/integrations/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify(data ?? {}),
    })
    return res.json() as Promise<ActionResult<T>>
  }

  return {
    create: (collection, data, recordId) =>
      execTool('records.create', { collection, data, recordId }),
    update: (collection, recordId, data) =>
      execTool('records.update', { collection, recordId, data }),
    remove: (collection, recordId) => execTool('records.delete', { collection, recordId }),
    get: (collection, recordId) => execTool('records.get', { collection, recordId }),
    query: (collection, options) => execTool('records.query', { collection, ...options }),
    integration: callIntegration,
    registerUser: (opts) => execTool('users.register', { ...opts }),
  }
}

// On an unexpected throw, return a clean envelope. The real error/stack is only
// exposed behind ?__debug=1 (never leaked to normal callers).
app.onError((err, c) => {
  const url = new URL(c.req.url)
  if (url.pathname.startsWith('/api/')) {
    if (c.env.ALLOW_DEBUG_ROUTES === 'true' && url.searchParams.get('__debug') === '1') {
      return c.json(
        {
          error: 'server',
          message: String((err as Error)?.message ?? err),
          stack: String((err as Error)?.stack ?? '').split('\n').slice(0, 5).join(' || '),
        },
        500,
      )
    }
    return c.json({ error: 'Something went wrong on our end.', code: 'UPSTREAM' }, 500)
  }
  return c.text('Internal Server Error', 500)
})

export default app
