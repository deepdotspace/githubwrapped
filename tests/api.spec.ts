import { test, expect } from '@playwright/test'

/**
 * API tests for the GitHub Wrapped data layer. The unknown-user case is free
 * (the contributions fetch gates the billed REST calls, so a 404 never bills).
 * The known-user case makes one real set of github-integration calls per run.
 */
test.describe('GitHub Wrapped API', () => {
  test('auth proxy forwards to auth worker', async ({ request }) => {
    const res = await request.get('/api/auth/ok')
    expect(res.ok()).toBeTruthy()
  })

  test('unknown user returns a clean 404 (no billed calls)', async ({ request }) => {
    const res = await request.get('/api/wrapped/this-user-surely-does-not-exist-xyz123')
    expect(res.status()).toBe(404)
    const body = await res.json()
    expect(body.code).toBe('NOT_FOUND')
  })

  test('a known user returns real WrappedStats', async ({ request }) => {
    const res = await request.get('/api/wrapped/torvalds')
    expect(res.ok()).toBeTruthy()
    const body = await res.json()
    expect(String(body.username).toLowerCase()).toBe('torvalds')
    expect(body.totalContributions).toBeGreaterThan(0)
    expect(body.personality?.name).toBeTruthy()
    expect(Array.isArray(body.calendar)).toBeTruthy()
    expect(body.cardStats?.length).toBe(4)
    // The story covers one calendar year, never GitHub's rolling 12-month window.
    const years = new Set((body.calendar as Array<{ date: string }>).map((d) => d.date.slice(0, 4)))
    expect([...years]).toEqual([String(body.year)])
  })
})

test.describe('Analytics', () => {
  test('the beacon accepts a known event type', async ({ request }) => {
    const res = await request.post('/api/t', { data: { type: 'view', vid: 'test-visitor', path: '/', source: 'api-test' } })
    expect(res.status()).toBe(204)
  })

  test('the beacon rejects an unknown event type', async ({ request }) => {
    const res = await request.post('/api/t', { data: { type: 'drop_table' } })
    expect(res.status()).toBe(400)
  })

  test('the beacon rejects a null body', async ({ request }) => {
    const res = await request.post('/api/t', { data: 'null', headers: { 'Content-Type': 'application/json' } })
    expect(res.status()).toBe(400)
  })

  test('admin stats require sign-in', async ({ request }) => {
    const res = await request.get('/api/admin/stats')
    expect(res.status()).toBe(401)
  })
})

test.describe('Sign-in return path', () => {
  test('a safe next path is remembered and used after sign-in', async ({ request }) => {
    const start = await request.get('/api/auth/social-redirect?provider=github&next=/admin', { maxRedirects: 0 })
    expect(start.headers()['set-cookie']).toContain('gw_next=%2Fadmin')
    const done = await request.get('/api/auth/oauth-complete', { maxRedirects: 0, headers: { Cookie: 'gw_next=%2Fadmin' } })
    expect(done.status()).toBe(302)
    expect(new URL(done.headers()['location']).pathname).toBe('/admin')
  })

  test('an unsafe next path is ignored', async ({ request }) => {
    for (const next of ['//evil.com', '/%0d%0aX-Injected:1', 'https://evil.com']) {
      const res = await request.get(`/api/auth/social-redirect?provider=github&next=${encodeURIComponent(next)}`, { maxRedirects: 0 })
      expect(res.headers()['set-cookie'] ?? '').not.toContain('gw_next')
    }
    const done = await request.get('/api/auth/oauth-complete', { maxRedirects: 0, headers: { Cookie: 'gw_next=%2F%2Fevil.com' } })
    expect(new URL(done.headers()['location']).pathname).toBe('/')
  })
})
