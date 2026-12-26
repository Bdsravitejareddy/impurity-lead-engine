import { useEffect, useRef } from 'react'

// The live background. Soft glow blobs drift on every page; on top of them
// each page has its own moving motif:
//   aura      glass hexagons                         (Today, Overview, Settings, login)
//   molecule  ring molecules with orbiting electrons (Opportunities, lead dossier, Find buyers, Research)
//   network   people as nodes, signals along links   (Contacts, Contact 360)
//   flow      particles moving through stages        (Pipeline)
//   spectrum  mass-spec peaks and a scanning line    (Evidence, Crawler)
// Everything leans toward the cursor (deeper layers move more) and a glow
// follows the pointer. Decorative only: hidden from screen readers, never
// takes clicks, and holds still when the system asks for reduced motion.
export type BackdropTheme = 'aura' | 'molecule' | 'network' | 'flow' | 'spectrum'

const THEME_BY_PAGE: Record<string, BackdropTheme> = {
  today: 'aura', overview: 'aura', settings: 'aura',
  opportunities: 'molecule', detail: 'molecule', molecule: 'molecule', buyers: 'molecule', research: 'molecule',
  contacts: 'network', contact: 'network',
  pipeline: 'flow',
  evidence: 'spectrum', crawler: 'spectrum',
}
export const themeForPage = (page: string): BackdropTheme => THEME_BY_PAGE[page] ?? 'aura'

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

const reducedMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

/** A six-membered ring with substituents, wrapped in three tilted electron orbits. */
function Molecule({ seed, still }: { seed: number; still: boolean }) {
  const at = (i: number, r: number) => { const a = Math.PI / 3 * i - Math.PI / 2; return [200 + r * Math.cos(a), 200 + r * Math.sin(a)] }
  const ring = Array.from({ length: 6 }, (_, i) => at(i, 58))
  const subs = ([[0, 'N'], [2, 'O'], [4, 'Cl']] as const).map(([i, label]) => ({ from: ring[i], to: at(i, 104), label }))
  const orbit = 'M30 200 a170 62 0 1 0 340 0 a170 62 0 1 0 -340 0'
  const inner = (v: number) => 200 + (v - 200) * 0.78
  return <svg className="aura-motif aura-molecule" viewBox="0 0 400 400">
    <g className="orbits" style={{ animationDuration: `${60 + seed * 9}s`, animationDirection: seed % 2 ? 'reverse' : 'normal' }}>
      {[0, 60, 120].map((rot, k) => { const dur = 5 + k * 1.7 + seed * 0.6; return <g key={k} transform={`rotate(${rot} 200 200)`}>
        <path className="orbit" d={orbit}/>
        <circle className="electron" r="6" cx={still ? 30 : 0} cy={still ? 200 : 0}>
          {!still && <animateMotion dur={`${dur}s`} repeatCount="indefinite" path={orbit} begin={`-${k * 1.3}s`}/>}
        </circle>
        {!still && <circle className="electron trail" r="3"><animateMotion dur={`${dur}s`} repeatCount="indefinite" path={orbit} begin={`-${k * 1.3 + 0.18}s`}/></circle>}
      </g> })}
    </g>
    <g className="skeleton">
      {ring.map((p, i) => { const q = ring[(i + 1) % 6]; return <line key={i} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]}/> })}
      {[0, 2, 4].map(i => { const p = ring[i], q = ring[(i + 1) % 6]; return <line key={'d' + i} className="double" x1={inner(p[0])} y1={inner(p[1])} x2={inner(q[0])} y2={inner(q[1])}/> })}
      {subs.map(s => <line key={s.label} x1={s.from[0]} y1={s.from[1]} x2={s.to[0]} y2={s.to[1]}/>)}
      {ring.map((p, i) => <circle key={i} className="atom" cx={p[0]} cy={p[1]} r="7"/>)}
      {subs.map(s => <g key={'a' + s.label}><circle className="atom hetero" cx={s.to[0]} cy={s.to[1]} r="15"/><text x={s.to[0]} y={s.to[1] + 5}>{s.label}</text></g>)}
    </g>
    <circle className="nucleus" cx="200" cy="200" r="18"/>
  </svg>
}

const NODES = [[80, 120], [230, 70], [380, 150], [520, 60], [660, 140], [820, 90], [940, 200], [150, 300], [320, 280], [480, 330], [640, 290], [800, 330], [100, 480], [280, 460], [450, 520], [610, 470], [780, 520], [930, 430]]
const EDGES = NODES.flatMap((a, i) => NODES.map((b, j) => ({ i, j, d: Math.hypot(a[0] - b[0], a[1] - b[1]) })).filter(e => e.j > i && e.d < 200))

function Network({ still }: { still: boolean }) {
  return <svg className="aura-motif aura-network" viewBox="0 0 1000 600" preserveAspectRatio="xMidYMid slice">
    {EDGES.map(({ i, j }, k) => <line key={k} x1={NODES[i][0]} y1={NODES[i][1]} x2={NODES[j][0]} y2={NODES[j][1]}/>)}
    {!still && EDGES.filter((_, k) => k % 3 === 0).map(({ i, j }, k) => <circle key={'s' + k} className="signal" r="4">
      <animateMotion dur={`${3 + (k % 4)}s`} begin={`-${k * 0.7}s`} repeatCount="indefinite" path={`M${NODES[i][0]} ${NODES[i][1]} L${NODES[j][0]} ${NODES[j][1]}`}/>
    </circle>)}
    {NODES.map(([x, y], i) => <g key={i}>
      <circle className="halo" cx={x} cy={y} r="20">{!still && <animate attributeName="r" values="14;26;14" dur={`${4 + (i % 5)}s`} begin={`-${i * 0.6}s`} repeatCount="indefinite"/>}</circle>
      <circle className="node" cx={x} cy={y} r={i % 4 === 0 ? 9 : 6}/>
    </g>)}
  </svg>
}

function Flow({ still }: { still: boolean }) {
  const lanes = [0, 1, 2, 3].map(k => `M-40 ${150 + k * 95} C 220 ${90 + k * 95}, 420 ${230 + k * 95}, 640 ${150 + k * 95} S 900 ${110 + k * 95}, 1040 ${170 + k * 95}`)
  return <svg className="aura-motif aura-flow" viewBox="0 0 1000 600" preserveAspectRatio="xMidYMid slice">
    {[200, 400, 600, 800].map(x => <line key={x} className="stage" x1={x} y1="60" x2={x} y2="560"/>)}
    {lanes.map((d, k) => <g key={k}>
      <path className="lane" d={d}/>
      {!still && [0, 1, 2, 3, 4].map(n => <circle key={n} className={`particle${n % 2 ? ' warm' : ''}`} r={n % 2 ? 4 : 6}>
        <animateMotion dur={`${11 + k * 2}s`} begin={`-${n * (11 + k * 2) / 5}s`} repeatCount="indefinite" path={d}/>
      </circle>)}
    </g>)}
  </svg>
}

function Spectrum({ still }: { still: boolean }) {
  const peaks = Array.from({ length: 34 }, (_, i) => ({ x: 40 + i * 28, h: Math.round(40 + Math.abs(Math.sin(i * 1.7) * 260 + Math.cos(i * 0.6) * 90)) }))
  return <svg className="aura-motif aura-spectrum" viewBox="0 0 1000 600" preserveAspectRatio="xMidYMax slice">
    <line className="axis" x1="20" y1="560" x2="980" y2="560"/>
    {peaks.map((p, i) => { const dur = `${5 + (i % 6)}s`, begin = `-${i * 0.4}s`, low = Math.round(p.h * 0.35); return <rect key={i} className={`peak${i % 3 === 0 ? ' warm' : ''}`} x={p.x} width="6" y={560 - p.h} height={p.h} rx="3">
      {!still && <animate attributeName="height" values={`${p.h};${low};${p.h}`} dur={dur} begin={begin} repeatCount="indefinite"/>}
      {!still && <animate attributeName="y" values={`${560 - p.h};${560 - low};${560 - p.h}`} dur={dur} begin={begin} repeatCount="indefinite"/>}
    </rect> })}
    {!still && <rect className="scan" x="20" y="40" width="3" height="520"><animate attributeName="x" values="20;980;20" dur="14s" repeatCount="indefinite"/></rect>}
  </svg>
}

const MOTIF_SPOTS: Record<Exclude<BackdropTheme, 'aura'>, { x: number; y: number; s: string; depth: number }[]> = {
  molecule: [{ x: 86, y: 28, s: 'min(34vmax,520px)', depth: 70 }, { x: 8, y: 80, s: 'min(24vmax,360px)', depth: 120 }, { x: 54, y: 98, s: 'min(16vmax,240px)', depth: 160 }],
  network: [{ x: 50, y: 50, s: '110vmax', depth: 40 }],
  flow: [{ x: 50, y: 55, s: '110vmax', depth: 40 }],
  spectrum: [{ x: 50, y: 62, s: '110vmax', depth: 30 }],
}

/** `parallax={false}` keeps the shapes in place when the cursor moves (the landing page);
 * the glow still follows the pointer. */
export default function AuraBackdrop({ theme = 'aura', parallax = true }: { theme?: BackdropTheme; parallax?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const still = reducedMotion()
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
      if (parallax) { tx = e.clientX / window.innerWidth * 2 - 1; ty = e.clientY / window.innerHeight * 2 - 1 }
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
  }, [parallax])

  return <div className={`aura-bg theme-${theme}`} ref={ref} aria-hidden="true" data-theme={theme}>
    {BLOBS.map((b, i) => <div key={i} className="aura-layer" style={{ left: `${b.x}%`, top: `${b.y}%`, ['--d' as any]: `${b.depth}px` }}>
      <div className="aura-blob" style={{ width: `${b.size}vmax`, height: `${b.size}vmax`, background: `radial-gradient(closest-side, ${b.c}, transparent)`, animationDuration: `${b.dur}s`, animationDelay: `${-i * 7}s` }}/>
    </div>)}
    {theme === 'aura' && HEXES.map((h, i) => <div key={i} className="aura-layer" style={{ left: `${h.x}%`, top: `${h.y}%`, ['--d' as any]: `${h.depth}px` }}>
      <svg className="aura-hex" viewBox="0 0 120 104" style={{ width: h.s, ['--r' as any]: `${h.r}deg`, animationDuration: `${h.dur}s`, animationDelay: `${-i * 3}s` }}>
        <path d="M30 2 L90 2 L118 52 L90 102 L30 102 L2 52 Z"/>{i % 2 === 0 && <circle cx="60" cy="52" r="20"/>}
      </svg>
    </div>)}
    {theme !== 'aura' && MOTIF_SPOTS[theme].map((m, i) => <div key={theme + i} className="aura-layer" style={{ left: `${m.x}%`, top: `${m.y}%`, ['--d' as any]: `${m.depth}px` }}>
      <div className="aura-motif-wrap" style={{ width: m.s }}>
        {theme === 'molecule' && <Molecule seed={i} still={still}/>}
        {theme === 'network' && <Network still={still}/>}
        {theme === 'flow' && <Flow still={still}/>}
        {theme === 'spectrum' && <Spectrum still={still}/>}
      </div>
    </div>)}
    <div className="aura-cursor"/>
  </div>
}
