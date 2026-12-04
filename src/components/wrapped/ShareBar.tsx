/**
 * ShareBar — the share controls on the final Trophy Card.
 *
 *   - "Share your year ↗" : X intent with cheeky text + the story link
 *   - native "Share…"     : Web Share API; attaches the rendered card image when
 *                           the platform supports canShare({files}), else the link
 *   - "Save image"        : downloads the rendered 1080x1350 card (card-image.ts)
 * Plus "Replay ↺" to re-run the story from the top.
 *
 * Shared links carry utm_source=<platform>&utm_medium=share so the admin
 * dashboard can tell which shares bring people back. Every button is tracked.
 */

import { useEffect, useRef, useState } from 'react'
import { useToast } from '../ui'
import { track } from '../../lib/track'
import { renderCardImage } from '../../lib/wrapped/card-image'
import type { WrappedStats } from '../../lib/wrapped/types'

const MONO = "'JetBrains Mono', monospace"

interface ShareBarProps {
  stats: WrappedStats
  onReplay: () => void
}

export function ShareBar({ stats, onReplay }: ShareBarProps) {
  const { username, year } = stats
  const fileName = `github-wrapped-${username}-${year}.png`
  const { success, error, info } = useToast()
  const [canNativeShare, setCanNativeShare] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // The card file is drawn as soon as the share bar scrolls into view: iOS only
  // allows navigator.share() while the tap is fresh, so nothing slow may run
  // between the tap and the share call.
  const cardFile = useRef<File | null>(null)

  useEffect(() => {
    setCanNativeShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function')
    const el = rootRef.current
    if (!el) return
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      io.disconnect()
      renderCardImage(stats)
        .then((blob) => (cardFile.current = new File([blob], fileName, { type: 'image/png' })))
        .catch(() => {})
    })
    io.observe(el)
    return () => io.disconnect()
  }, [stats, fileName])

  const storyUrl = (platform: string) =>
    `${window.location.origin}/${username}?utm_source=${platform}&utm_medium=share`
  const persona = stats.personality.name.toLowerCase()
  const tweetText = `My GitHub Wrapped ${year}: turns out I'm ${persona}. What did your year in code look like?`

  function shareToX() {
    track('click', { target: 'share_x', username })
    const intent = `https://twitter.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(storyUrl('x'))}`
    window.open(intent, '_blank', 'noopener,noreferrer')
  }

  async function nativeShare() {
    track('click', { target: 'share_native', username })
    const url = storyUrl('share_sheet')
    const file = cardFile.current
    try {
      // Share the card image itself where the platform allows it, else the link.
      if (file && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'GitHub Wrapped', text: `${tweetText} ${url}` })
      } else {
        await navigator.share({ title: 'GitHub Wrapped', text: tweetText, url })
      }
    } catch (e) {
      // AbortError = the user dismissed the sheet; not worth a toast.
      if ((e as DOMException)?.name !== 'AbortError') {
        try {
          await navigator.clipboard?.writeText(url)
          info('Link copied', 'Native sharing was not available, so we copied your link instead.')
        } catch {
          info('Sharing was not available', 'Use "Share your year" to post it instead.')
        }
      }
    }
  }

  async function saveImage() {
    track('click', { target: 'save_image', username })
    try {
      const file = cardFile.current ?? new File([await renderCardImage(stats)], fileName, { type: 'image/png' })
      const href = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.href = href
      a.download = file.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
      success('Saved your card', 'It is in your downloads. Flex away.')
    } catch {
      error('Could not draw your card', 'Give it a second and try again.')
    }
  }

  const pillBase: React.CSSProperties = {
    fontFamily: MONO,
    fontSize: 14,
    fontWeight: 600,
    padding: '13px 24px',
    borderRadius: 999,
    cursor: 'pointer',
    border: 'none',
    whiteSpace: 'nowrap',
  }

  return (
    <div ref={rootRef} style={{ display: 'flex', gap: 12, marginTop: 22, flexWrap: 'wrap', justifyContent: 'center' }}>
      <button
        type="button"
        onClick={shareToX}
        style={{ ...pillBase, color: '#14052e', background: '#fff', boxShadow: '0 10px 30px rgba(0,0,0,.3)' }}
      >
        Share your year ↗
      </button>

      {canNativeShare && (
        <button
          type="button"
          onClick={nativeShare}
          style={{ ...pillBase, color: '#fff', background: 'rgba(255,255,255,.14)', border: '1px solid rgba(255,255,255,.3)' }}
        >
          Share…
        </button>
      )}

      <button
        type="button"
        onClick={saveImage}
        style={{ ...pillBase, color: '#fff', background: 'rgba(255,255,255,.14)', border: '1px solid rgba(255,255,255,.3)' }}
      >
        Save image
      </button>

      <button
        type="button"
        onClick={() => {
          track('click', { target: 'replay', username })
          onReplay()
        }}
        style={{ ...pillBase, color: '#fff', background: 'rgba(255,255,255,.14)', border: '1px solid rgba(255,255,255,.3)' }}
      >
        Replay ↺
      </button>
    </div>
  )
}

export default ShareBar
