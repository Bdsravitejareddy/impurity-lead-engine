import { useEffect, useMemo, useRef, useState } from 'react'
import { KINDS, dotRadius, drift, kindInfo, type Bubble, type BubbleKind, type Drifter } from '../lib/bubbles'

// Today at a glance: a very simple overview (one count per kind of action)
// with small coloured bubbles floating around it, one per item. Hover a
// bubble for who/what, click to open it. Clicking a count highlights its
// bubbles and lists them. Holds still under reduced motion.
export default function TodayBubbles({ bubbles, onOpen }: { bubbles: Bubble[]; onOpen: (b: Bubble) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const nodes = useRef<(HTMLButtonElement | null)[]>([])
  const [focus, setFocus] = useState<BubbleKind | null>(null)
  const [hover, setHover] = useState<Bubble | null>(null)
  const counts = useMemo(() => new Map(KINDS.map(k => [k.kind, bubbles.filter(b => b.kind === k.kind).length])), [bubbles])
  const tiles = KINDS.filter(k => counts.get(k.kind) || k.kind === 'reply' || k.kind === 'followup')

  useEffect(() => {
    const el = box.current
    if (!el) return
    let w = el.clientWidth, h = el.clientHeight
    const dots: Drifter[] = bubbles.map((b, i) => {
      const a = i * 2.399, r = dotRadius(b.weight)
      return { x: w / 2 + Math.cos(a) * (w * 0.42) * ((i % 7) + 3) / 10, y: h / 2 + Math.sin(a) * (h * 0.42) * ((i % 5) + 4) / 9, vx: Math.cos(a) * 0.3, vy: Math.sin(a) * 0.3, r }
    })
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    let pointer: { x: number; y: number } | null = null, frame = 0
    const paint = () => dots.forEach((d, i) => { const n = nodes.current[i]; if (n) n.style.transform = `translate(${(d.x - d.r).toFixed(1)}px,${(d.y - d.r).toFixed(1)}px)` })
    for (let k = 0; k < 60; k++) drift(dots, w, h)
    paint()
    const loop = (t: number) => { drift(dots, w, h, pointer, t); paint(); frame = requestAnimationFrame(loop) }
    if (!reduce) frame = requestAnimationFrame(loop)
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); pointer = { x: e.clientX - r.left, y: e.clientY - r.top } }
    const leave = () => { pointer = null }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { w = el.clientWidth; h = el.clientHeight }) : null
    ro?.observe(el)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => { cancelAnimationFrame(frame); ro?.disconnect(); el.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', leave) }
  }, [bubbles])

  const listed = focus ? bubbles.filter(b => b.kind === focus) : []
  return <section className={`panel glance${focus ? ' focused' : ''}`}>
    <div className="glance-field" ref={box} aria-hidden={false}>
      {bubbles.map((b, i) => { const r = dotRadius(b.weight); return <button type="button" key={b.key} ref={el => { nodes.current[i] = el }}
        className={`dot${b.overdue ? ' overdue' : ''}${focus && focus !== b.kind ? ' dim' : ''}`} style={{ width: r * 2, height: r * 2, ['--c' as any]: kindInfo(b.kind).color }}
        onClick={() => onOpen(b)} onMouseEnter={() => setHover(b)} onMouseLeave={() => setHover(h => h?.key === b.key ? null : h)} onFocus={() => setHover(b)} onBlur={() => setHover(null)}
        aria-label={`${kindInfo(b.kind).label}: ${b.title}. ${b.detail}`}/> })}
    </div>
    <div className="glance-body">
      <h3>Today at a glance</h3>
      <div className="glance-tiles">{tiles.map(k => <button type="button" key={k.kind} className={`glance-tile${focus === k.kind ? ' on' : ''}${counts.get(k.kind) ? '' : ' zero'}`} style={{ ['--c' as any]: k.color }}
        onClick={() => setFocus(f => f === k.kind ? null : k.kind)} aria-pressed={focus === k.kind}>
        <b>{counts.get(k.kind) || 0}</b><span><i/>{k.label}</span></button>)}</div>
      {focus && <ul className="glance-list">{listed.slice(0, 8).map(b => <li key={b.key}><button type="button" className="linklike" onClick={() => onOpen(b)}><strong>{b.title}</strong> · {b.detail}</button></li>)}{listed.length > 8 && <li className="muted">+{listed.length - 8} more: hover the {kindInfo(focus).label.toLowerCase()} bubbles</li>}</ul>}
    </div>
    {hover && <div className="bubble-tip" style={{ ['--c' as any]: kindInfo(hover.kind).color }}><span>{kindInfo(hover.kind).label}</span><strong>{hover.title}</strong><p>{hover.detail}</p><em>{kindInfo(hover.kind).action} →</em></div>}
  </section>
}
