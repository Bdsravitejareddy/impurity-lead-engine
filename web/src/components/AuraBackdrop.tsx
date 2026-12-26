import { useEffect, useRef } from 'react'

// The live Aura background: soft glow blobs and glass hexagon "molecules" that
// drift on their own and lean toward the cursor (deeper layers move more), plus
// a glow that follows the pointer. Decorative only: hidden from screen readers,
// never takes clicks, and holds still when the system asks for reduced motion.
const BLOBS = [
  { c: 'rgba(222,140,236,.55)', size: 46, x: 72, y: -6, depth: 46, dur: 26 },
  { c: 'rgba(165,150,252,.5)', size: 40, x: 92, y: 22, depth: 70, dur: 31 },
  { c: 'rgba(252,184,140,.42)', size: 44, x: -6, y: 56, depth: 38, dur: 29 },
  { c: 'rgba(190,170,252,.4)', size: 42, x: 62, y: 88, depth: 58, dur: 35 },
]
const HEXES = [
  { x: 8, y: 18, s: 64, depth: 90, r: 12, dur: 18 },
  { x: 86, y: 12, s: 44, depth: 120, r: -18, dur: 22 },
  { x: 92, y: 64, s: 80, depth: 70, r: 24, dur: 26 },
  { x: 18, y: 82, s: 40, depth: 140, r: -8, dur: 20 },
  { x: 50, y: 40, s: 30, depth: 160, r: 30, dur: 24 },
  { x: 68, y: 92, s: 52, depth: 100, r: -26, dur: 28 },
]

export default function AuraBackdrop() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof window === 'undefined') return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let frame = 0, tx = 0, ty = 0, x = 0, y = 0, px = -9999, py = -9999
    const tick = () => {
      x += (tx - x) * 0.08; y += (ty - y) * 0.08
      el.style.setProperty('--mx', x.toFixed(4)); el.style.setProperty('--my', y.toFixed(4))
      el.style.setProperty('--px', `${px}px`); el.style.setProperty('--py', `${py}px`)
      frame = Math.abs(tx - x) + Math.abs(ty - y) > 0.001 ? requestAnimationFrame(tick) : 0
    }
    const move = (e: PointerEvent) => {
      if (reduce?.matches) return
      tx = e.clientX / window.innerWidth * 2 - 1; ty = e.clientY / window.innerHeight * 2 - 1
      px = e.clientX; py = e.clientY
      el.classList.add('pointer')
      if (!frame) frame = requestAnimationFrame(tick)
    }
    const leave = () => { tx = 0; ty = 0; el.classList.remove('pointer'); if (!frame) frame = requestAnimationFrame(tick) }
    const motion = () => { if (reduce?.matches) { tx = ty = x = y = 0; tick(); el.classList.remove('pointer') } }
    window.addEventListener('pointermove', move, { passive: true })
    document.documentElement.addEventListener('pointerleave', leave)
    reduce?.addEventListener?.('change', motion)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move)
      document.documentElement.removeEventListener('pointerleave', leave)
      reduce?.removeEventListener?.('change', motion)
    }
  }, [])

  return <div className="aura-bg" ref={ref} aria-hidden="true">
    {BLOBS.map((b, i) => <div key={i} className="aura-layer" style={{ left: `${b.x}%`, top: `${b.y}%`, ['--d' as any]: `${b.depth}px` }}>
      <div className="aura-blob" style={{ width: `${b.size}vmax`, height: `${b.size}vmax`, background: `radial-gradient(closest-side, ${b.c}, transparent)`, animationDuration: `${b.dur}s`, animationDelay: `${-i * 7}s` }}/>
    </div>)}
    {HEXES.map((h, i) => <div key={i} className="aura-layer" style={{ left: `${h.x}%`, top: `${h.y}%`, ['--d' as any]: `${h.depth}px` }}>
      <svg className="aura-hex" viewBox="0 0 120 104" style={{ width: h.s, ['--r' as any]: `${h.r}deg`, animationDuration: `${h.dur}s`, animationDelay: `${-i * 3}s` }}>
        <path d="M30 2 L90 2 L118 52 L90 102 L30 102 L2 52 Z"/>{i % 2 === 0 && <circle cx="60" cy="52" r="20"/>}
      </svg>
    </div>)}
    <div className="aura-cursor"/>
  </div>
}
