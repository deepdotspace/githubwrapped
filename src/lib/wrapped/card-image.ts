/**
 * Draws the trophy card as a 1080x1350 PNG (the 4:5 portrait size X, LinkedIn
 * and Instagram all show uncropped) for "Save image" and the native share sheet.
 * Same content as the on-page card, plus the story link and a DeepSpace credit,
 * so every shared image leads back here.
 */

import type { WrappedStats } from './types'

const W = 1080
const H = 1350
const BRICOLAGE = "'Bricolage Grotesque', sans-serif"
const MONO = "'JetBrains Mono', monospace"
const SPACE = "'Space Grotesk', sans-serif"
const STAR_PATH = new Path2D(
  'M0-12 1.5-3.6 6.4-6.4 3.6-1.5 12 0 3.6 1.5 6.4 6.4 1.5 3.6 0 12-1.5 3.6-6.4 6.4-3.6 1.5-12 0-3.6-1.5-6.4-6.4-1.5-3.6Z',
)

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.referrerPolicy = 'no-referrer'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

/** Greedy word wrap at the context's current font. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

export async function renderCardImage(stats: WrappedStats): Promise<Blob> {
  await Promise.all([
    document.fonts.load(`800 96px ${BRICOLAGE}`),
    document.fonts.load(`700 60px ${BRICOLAGE}`),
    document.fonts.load(`600 24px ${MONO}`),
    document.fonts.load(`700 40px ${SPACE}`),
  ]).catch(() => {})
  const avatar = stats.avatarUrl ? await loadImage(stats.avatarUrl) : null

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!

  // Background: the trophy section's violet gradient.
  const bg = ctx.createRadialGradient(W * 0.78, H * 0.14, 0, W * 0.78, H * 0.14, H * 1.25)
  bg.addColorStop(0, '#00e5ff')
  bg.addColorStop(0.4, '#6a3cff')
  bg.addColorStop(0.72, '#3a0ca3')
  bg.addColorStop(1, '#14052e')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // A few soft squares, echoing the story's particle field.
  const squares: Array<[number, number, number, string]> = [
    [70, 120, 22, '#7af9ff'], [960, 90, 16, '#ff8ac4'], [1010, 520, 24, '#9bff5e'],
    [40, 760, 18, '#c9a3ff'], [990, 980, 20, '#7af9ff'], [110, 1180, 14, '#ff8ac4'],
  ]
  for (const [x, y, s, c] of squares) {
    ctx.globalAlpha = 0.55
    ctx.fillStyle = c
    roundRect(ctx, x, y, s, s, 5)
    ctx.fill()
  }
  ctx.globalAlpha = 1

  // Measure the card's content to size the glass panel.
  const cardX = 90
  const cardW = W - cardX * 2
  const pad = 64
  const innerW = cardW - pad * 2

  ctx.font = `800 104px ${BRICOLAGE}`
  let nameSize = 104
  let nameLines = wrap(ctx, stats.personality.name, innerW)
  while (nameLines.length > 3 && nameSize > 64) {
    nameSize -= 8
    ctx.font = `800 ${nameSize}px ${BRICOLAGE}`
    nameLines = wrap(ctx, stats.personality.name, innerW)
  }
  ctx.font = `500 30px ${SPACE}`
  const axesLines = stats.isQuietYear ? [] : wrap(ctx, stats.personality.axes.join(' · '), innerW)
  const statRows = Math.ceil(stats.cardStats.length / 2)

  const headerH = 120
  const nameH = nameLines.length * nameSize * 0.95
  const axesH = axesLines.length ? 20 + axesLines.length * 40 : 0
  const statsH = statRows * 130
  const cardH = pad + headerH + 48 + nameH + axesH + 56 + statsH + pad - 30
  const cardY = Math.max(110, (H - 170 - cardH) / 2)

  // Glass card.
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,.45)'
  ctx.shadowBlur = 80
  ctx.shadowOffsetY = 30
  roundRect(ctx, cardX, cardY, cardW, cardH, 56)
  ctx.fillStyle = 'rgba(255,255,255,.13)'
  ctx.fill()
  ctx.restore()
  roundRect(ctx, cardX, cardY, cardW, cardH, 56)
  ctx.strokeStyle = 'rgba(255,255,255,.32)'
  ctx.lineWidth = 2
  ctx.stroke()

  let y = cardY + pad
  const x = cardX + pad

  // Header: avatar, handle, year.
  const av = 112
  ctx.save()
  ctx.beginPath()
  ctx.arc(x + av / 2, y + av / 2, av / 2, 0, Math.PI * 2)
  ctx.closePath()
  if (avatar) {
    ctx.clip()
    ctx.drawImage(avatar, x, y, av, av)
  } else {
    ctx.fillStyle = '#140a2e'
    ctx.fill()
  }
  ctx.restore()
  ctx.beginPath()
  ctx.arc(x + av / 2, y + av / 2, av / 2 + 2, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(122,249,255,.45)'
  ctx.lineWidth = 4
  ctx.stroke()

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#fff'
  ctx.font = `700 42px ${SPACE}`
  ctx.fillText(`@${stats.username}`, x + av + 28, y + 50)
  ctx.fillStyle = 'rgba(255,255,255,.68)'
  ctx.font = `600 24px ${MONO}`
  ctx.letterSpacing = '3px'
  ctx.fillText(`GITHUB WRAPPED ${stats.year}`, x + av + 28, y + 94)
  ctx.letterSpacing = '0px'
  y += headerH + 48

  // Personality, in the card's cyan-violet-pink gradient.
  const grad = ctx.createLinearGradient(x, 0, x + innerW, 0)
  grad.addColorStop(0, '#7af9ff')
  grad.addColorStop(0.5, '#c9a3ff')
  grad.addColorStop(1, '#ff8ac4')
  ctx.fillStyle = grad
  ctx.font = `800 ${nameSize}px ${BRICOLAGE}`
  for (const line of nameLines) {
    y += nameSize * 0.95
    ctx.fillText(line, x, y - nameSize * 0.18)
  }

  if (axesLines.length) {
    y += 20
    ctx.fillStyle = 'rgba(255,255,255,.85)'
    ctx.font = `500 30px ${SPACE}`
    for (const line of axesLines) {
      y += 40
      ctx.fillText(line, x, y - 8)
    }
  }
  y += 56

  // Stats, two columns.
  const colW = innerW / 2
  stats.cardStats.forEach((s, i) => {
    const sx = x + (i % 2) * colW
    const sy = y + Math.floor(i / 2) * 130
    ctx.fillStyle = 'rgba(255,255,255,.62)'
    ctx.font = `600 22px ${MONO}`
    ctx.fillText(s.label.toUpperCase(), sx, sy + 22)
    ctx.fillStyle = '#fff'
    ctx.font = `700 60px ${BRICOLAGE}`
    let value = s.value
    while (ctx.measureText(value).width > colW - 24 && value.length > 4) value = `${value.slice(0, -2)}…`
    ctx.fillText(value, sx, sy + 88)
  })

  // Footer: the story link and the DeepSpace credit.
  ctx.textAlign = 'center'
  ctx.fillStyle = '#eaffd0'
  ctx.font = `600 32px ${MONO}`
  ctx.fillText(`${location.host}/${stats.username}`, W / 2, H - 112)

  ctx.font = `600 24px ${MONO}`
  const credit = 'Made with DeepSpace'
  const creditW = ctx.measureText(credit).width
  const markSize = 30
  const startX = W / 2 - (creditW + markSize + 12) / 2
  ctx.save()
  ctx.translate(startX + markSize / 2, H - 66)
  ctx.scale(markSize / 32, markSize / 32)
  ctx.fillStyle = '#0d0f15'
  roundRect(ctx, -16, -16, 32, 32, 7)
  ctx.fill()
  ctx.fillStyle = '#f6f8f5'
  ctx.fill(STAR_PATH)
  ctx.restore()
  ctx.textAlign = 'left'
  ctx.fillStyle = 'rgba(234,255,208,.8)'
  ctx.fillText(credit, startX + markSize + 12, H - 58)

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the card.'))), 'image/png'),
  )
}
