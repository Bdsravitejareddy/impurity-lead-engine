import { useEffect, useMemo, useRef, useState } from 'react'
import { KINDS, homes, kindInfo, radiusFor, step, type Body, type Bubble, type BubbleKind } from '../lib/bubbles'

// A live field of today's actions. Bubbles drift around their group, part
// for the cursor, grow on hover and open the lead on click. Legend chips
// filter by kind. Holds still (but stays usable) under reduced motion.
const initials = (s: string) => s.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase()

export default function TodayBubbles({ bubbles, onOpen }: { bubbles: Bubble[]; onOpen: (b: Bubble) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const nodes = useRef<(HTMLButtonElement | null)[]>([])
  const [hidden, setHidden] = useState<Set<BubbleKind>>(new Set())
  const [hover, setHover] = useState<Bubble | null>(null)
  const [size, setSize] = useState({ w: 900, h: 440 })
  const shown = useMemo(() => bubbles.filter(b => !hidden.has(b.kind)), [bubbles, hidden])
  const counts = useMemo(() => new Map(KINDS.map(k => [k.kind, bubbles.filter(b => b.kind === k.kind).length])), [bubbles])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  useEffect(() => {
    const { w, h } = size
    const home = homes(shown.map(b => b.kind), w, h)
    const bodies: Body[] = shown.map((b, i) => {
      const hp = home.get(b.kind)!, a = i * 2.4
      return { x: hp.x + Math.cos(a) * 30, y: hp.y + Math.sin(a) * 30, vx: 0, vy: 0, r: radiusFor(b.weight, w, shown.length), hx: hp.x, hy: hp.y }
    })
    for (let k = 0; k < 220; k++) step(bodies, w, h)
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    let pointer: { x: number; y: number } | null = null, frame = 0
    const paint = () => bodies.forEach((b, i) => { const n = nodes.current[i]; if (n) n.style.transform = `translate(${(b.x - b.r).toFixed(1)}px,${(b.y - b.r).toFixed(1)}px)` })
    const loop = (t: number) => { step(bodies, w, h, pointer, t); paint(); frame = requestAnimationFrame(loop) }
    paint()
    if (!reduce) frame = requestAnimationFrame(loop)
    const el = box.current
    const move = (e: PointerEvent) => { const r = el!.getBoundingClientRect(); pointer = { x: e.clientX - r.left, y: e.clientY - r.top } }
    const leave = () => { pointer = null }
    el?.addEventListener('pointermove', move)
    el?.addEventListener('pointerleave', leave)
    return () => { cancelAnimationFrame(frame); el?.removeEventListener('pointermove', move); el?.removeEventListener('pointerleave', leave) }
  }, [shown, size])

  const toggle = (k: BubbleKind) => setHidden(prev => { const next = new Set(prev); next.has(k) ? next.delete(k) : next.add(k); return next })

  return <section className="panel bubbles">
    <div className="bubbles-head">
      <div><h3>Today at a glance</h3><p className="muted">Each bubble is one thing to act on. Bigger means more urgent. Click one to open it.</p></div>
      <div className="bubbles-legend">{KINDS.filter(k => counts.get(k.kind)).map(k => <button type="button" key={k.kind} className={`legend-chip${hidden.has(k.kind) ? ' off' : ''}`} onClick={() => toggle(k.kind)} aria-pressed={!hidden.has(k.kind)}>
        <i style={{ background: k.color }}/>{k.label}<b>{counts.get(k.kind)}</b></button>)}</div>
    </div>
    <div className="bubbles-field" ref={box}>
      {!bubbles.length && <p className="muted bubbles-empty">Nothing waiting. Run a search on Research or check Opportunities.</p>}
      {shown.map((b, i) => { const k = kindInfo(b.kind), r = radiusFor(b.weight, size.w, shown.length); return <button type="button" key={b.key} ref={el => { nodes.current[i] = el }}
        className={`bubble${b.overdue ? ' overdue' : ''}`} style={{ width: r * 2, height: r * 2, ['--c' as any]: k.color }}
        onClick={() => onOpen(b)} onMouseEnter={() => setHover(b)} onMouseLeave={() => setHover(h => h?.key === b.key ? null : h)} onFocus={() => setHover(b)} onBlur={() => setHover(null)}
        aria-label={`${k.label}: ${b.title}. ${b.detail}`}>
        <span className="bubble-text" style={{ fontSize: Math.max(10.5, Math.min(14, r / 3.3)) }}>{r >= 27 ? b.title : initials(b.title)}</span>
      </button> })}
      {hover && <div className="bubble-tip" style={{ ['--c' as any]: kindInfo(hover.kind).color }}><span>{kindInfo(hover.kind).label}</span><strong>{hover.title}</strong><p>{hover.detail}</p><em>{kindInfo(hover.kind).action} →</em></div>}
    </div>
  </section>
}
