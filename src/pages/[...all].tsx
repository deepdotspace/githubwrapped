import { Link } from 'react-router-dom'

export default function NotFound() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 18,
        padding: 24,
        textAlign: 'center',
        background: 'radial-gradient(125% 120% at 50% 28%, #0c7a4f 0%, #064d36 45%, #02160e 100%)',
      }}
    >
      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, letterSpacing: '.3em', color: '#9bff5e' }}>// 404</div>
      <h1 style={{ margin: 0, fontFamily: "'Bricolage Grotesque', sans-serif", fontWeight: 800, fontSize: 'clamp(40px,8vw,84px)', lineHeight: 0.9, letterSpacing: '-.03em', color: '#eaffd0' }}>
        Nothing to wrap here.
      </h1>
      <Link
        to="/"
        style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700, fontSize: 15, color: '#04140d', background: '#9bff5e', padding: '13px 26px', borderRadius: 999, textDecoration: 'none' }}
      >
        Wrap a GitHub year →
      </Link>
    </div>
  )
}
