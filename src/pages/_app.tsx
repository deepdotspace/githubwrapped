/**
 * App — global providers + shell.
 *
 * Generouted renders this around all routes.
 * Providers → auth gate → nav + page outlet.
 */

import { Suspense, useEffect, type ReactNode } from 'react'
import { Outlet, useLocation, useRouteError } from 'react-router-dom'
import { DeepSpaceAuthProvider, useAuthStatus } from 'deepspace'
import { RecordProvider, RecordScope } from 'deepspace'
import { ErrorScreen, ToastProvider } from '../components/ui'
import { SCOPE_ID } from '../constants'
import { schemas } from '../schemas'
import { track } from '../lib/track'

/** One `view` event per route the visitor lands on. The owner's /admin is not counted. */
function usePageViews() {
  const { pathname } = useLocation()
  useEffect(() => {
    if (!pathname.startsWith('/admin')) track('view')
  }, [pathname])
}

/** A dark, on-brand boot screen — no scaffold chrome. The story is full-bleed. */
function BootScreen() {
  return (
    <div
      className="flex h-screen w-full items-center justify-center"
      style={{ background: '#02160e', color: '#9bff5e', fontFamily: "'JetBrains Mono', monospace", letterSpacing: '.12em', fontSize: 13 }}
    >
      booting up your year...
    </div>
  )
}

export default function App() {
  usePageViews()
  return (
    <ToastProvider>
      <DeepSpaceAuthProvider>
        <AuthBoot>
          {/* data-testid="app-root" is the canonical "app shell mounted" hook
              every test relies on. Don't rename without updating templates/tests.
              This app is full-bleed immersive: no nav bar, no flex column shell —
              each route owns the whole viewport. */}
          <div
            data-testid="app-root"
            className="h-screen w-full overflow-y-auto overflow-x-hidden"
            style={{ background: '#02160e' }}
          >
            <Suspense fallback={<BootScreen />}>
              <Outlet />
            </Suspense>
          </div>
        </AuthBoot>
      </DeepSpaceAuthProvider>
    </ToastProvider>
  )
}

/**
 * Root error boundary. Generouted wires a `_app` `Catch` export to the root
 * route's errorElement, so any render-time crash in a page — a thrown error,
 * or a hooks-rule violation like React #310 — lands here instead of React
 * Router's raw minified screen. ErrorScreen decodes the error for the developer.
 */
export function Catch() {
  const error = useRouteError()
  return <ErrorScreen error={error} />
}

/** Waits for auth to resolve, then mounts the data layer. Distinct from the SDK's `AuthGate`. */
function AuthBoot({ children }: { children: ReactNode }) {
  const { isLoaded } = useAuthStatus()

  if (!isLoaded) {
    return <BootScreen />
  }

  return (
    <RecordProvider allowAnonymous>
      <RecordScope roomId={SCOPE_ID} schemas={schemas}>
        {children}
      </RecordScope>
    </RecordProvider>
  )
}
