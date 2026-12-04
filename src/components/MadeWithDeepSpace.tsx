/**
 * "Made with DeepSpace" pill. Links to deep.space with UTM tags naming the spot
 * it was clicked from, and records a `deepspace` click for the admin dashboard.
 */

import type { CSSProperties } from 'react'
import { deepSpaceUrl, track } from '../lib/track'

const MONO = "'JetBrains Mono', monospace"

/** The DeepSpace star mark (same path as deep.space's favicon). */
function Star({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-16 -16 32 32" aria-hidden>
      <rect x={-16} y={-16} width={32} height={32} rx={7} fill="#0d0f15" />
      <path
        fill="#f6f8f5"
        d="M0-12 1.5-3.6 6.4-6.4 3.6-1.5 12 0 3.6 1.5 6.4 6.4 1.5 3.6 0 12-1.5 3.6-6.4 6.4-3.6 1.5-12 0-3.6-1.5-6.4-6.4-1.5-3.6Z"
      />
    </svg>
  )
}

export function MadeWithDeepSpace({
  placement,
  tone = 'dark',
  style,
}: {
  /** Where the pill sits; sent to deep.space as utm_content. */
  placement: string
  /** dark = for light backgrounds, light = for dark backgrounds. */
  tone?: 'dark' | 'light'
  style?: CSSProperties
}) {
  const dark = tone === 'dark'
  return (
    <a
      href={deepSpaceUrl(placement)}
      target="_blank"
      rel="noopener"
      onClick={() => track('click', { target: 'deepspace' })}
      data-testid="made-with-deepspace"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '7px 13px 7px 8px',
        borderRadius: 999,
        fontFamily: MONO,
        fontSize: 12,
        fontWeight: 600,
        letterSpacing: '.02em',
        textDecoration: 'none',
        whiteSpace: 'nowrap',
        color: dark ? '#eaffd0' : '#04140d',
        background: dark ? 'rgba(4,20,13,.72)' : 'rgba(255,255,255,.92)',
        border: dark ? '1px solid rgba(234,255,208,.22)' : '1px solid rgba(255,255,255,.6)',
        boxShadow: '0 8px 24px -10px rgba(0,0,0,.45)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        ...style,
      }}
    >
      <Star size={18} />
      Made with DeepSpace
    </a>
  )
}
