import React, { useMemo, useState } from 'react'
import { INGREDIENTS, countFor, mix, mixColor } from '../lib/leadLab'

// Interactive landing-page lab. Click (or drag) a test tube to pour it into
// the flask; the flask mixes the colours and lists the leads that have every
// kind of evidence poured in.

const FLASK_TOP = 46
const FLASK_BOTTOM = 196

function Tube({ color, level, poured, pouring }: { color: string; level: number; poured: boolean; pouring: boolean }) {
  const top = 30 + (1 - level) * 120
  return (
    <svg viewBox="0 0 44 170" className={`tube-svg${pouring ? ' pouring' : ''}`} aria-hidden="true">
      <defs>
        <clipPath id={`tube-clip-${color.slice(1)}`}><path d="M10 12 H34 V146 a12 12 0 0 1 -24 0 Z" /></clipPath>
      </defs>
      <g clipPath={`url(#tube-clip-${color.slice(1)})`}>
        <rect x="0" y={top} width="44" height="170" fill={color} opacity={poured ? 0.35 : 0.9} className="tube-liquid" />
        <rect x="0" y={top} width="44" height="5" fill="#fff" opacity=".35" />
        {!poured && <>
          <circle cx="18" cy={top + 30} r="2.4" fill="#fff" opacity=".55" className="bubble b1" />
          <circle cx="26" cy={top + 60} r="1.8" fill="#fff" opacity=".5" className="bubble b2" />
          <circle cx="21" cy={top + 90} r="2" fill="#fff" opacity=".45" className="bubble b3" />
        </>}
      </g>
      <path d="M10 12 H34 V146 a12 12 0 0 1 -24 0 Z" fill="none" stroke="currentColor" strokeOpacity=".28" strokeWidth="1.6" />
      <rect x="6" y="6" width="32" height="8" rx="3" fill="none" stroke="currentColor" strokeOpacity=".32" strokeWidth="1.6" />
      <path d="M15 22 V140" stroke="#fff" strokeOpacity=".7" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  )
}

function Flask({ color, fill, bubbling }: { color: string; fill: number; bubbling: boolean }) {
  const surface = FLASK_BOTTOM - fill * (FLASK_BOTTOM - FLASK_TOP - 30)
  return (
    <svg viewBox="0 0 200 210" className="flask-svg" aria-hidden="true">
      <defs>
        <clipPath id="flask-clip"><path d="M80 10 H120 V70 L176 180 a18 18 0 0 1 -16 26 H40 a18 18 0 0 1 -16 -26 L80 70 Z" /></clipPath>
        <linearGradient id="flask-shine" x1="0" x2="1"><stop offset="0" stopColor="#fff" stopOpacity=".0" /><stop offset=".3" stopColor="#fff" stopOpacity=".35" /><stop offset=".5" stopColor="#fff" stopOpacity="0" /></linearGradient>
      </defs>
      <g clipPath="url(#flask-clip)">
        <rect x="0" y={surface} width="200" height="220" fill={color} className="flask-liquid" />
        <path d={`M0 ${surface} q25 -7 50 0 t50 0 t50 0 t50 0 V${surface + 12} H0 Z`} fill="#fff" opacity=".25" className="flask-wave" />
        {bubbling && [30, 62, 95, 128, 150].map((x, i) => <circle key={x} cx={x + 20} cy={200} r={3 + (i % 3)} fill="#fff" opacity=".55" className={`rise r${i}`} />)}
        <rect x="0" y="0" width="200" height="210" fill="url(#flask-shine)" />
      </g>
      <path d="M80 10 H120 V70 L176 180 a18 18 0 0 1 -16 26 H40 a18 18 0 0 1 -16 -26 L80 70 Z" fill="none" stroke="currentColor" strokeOpacity=".3" strokeWidth="2" />
      <rect x="74" y="4" width="52" height="10" rx="4" fill="none" stroke="currentColor" strokeOpacity=".35" strokeWidth="2" />
      {[110, 140, 170].map(y => <line key={y} x1="60" x2="72" y1={y} y2={y} stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" />)}
    </svg>
  )
}

export default function LeadLab({ leads, onOpen }: { leads: any[]; onOpen: (lead: any) => void }) {
  const [selected, setSelected] = useState<string[]>([])
  const [pouring, setPouring] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const counts = useMemo(() => Object.fromEntries(INGREDIENTS.map(i => [i.id, countFor(leads, i)])), [leads])
  const result = useMemo(() => mix(leads, selected), [leads, selected])
  const max = Math.max(1, ...Object.values(counts))

  const pour = (id: string) => {
    if (selected.includes(id)) { setSelected(selected.filter(x => x !== id)); return }
    setPouring(id)
    window.setTimeout(() => { setSelected(current => current.includes(id) ? current : [...current, id]); setPouring('') }, 650)
  }
  const names = INGREDIENTS.filter(i => selected.includes(i.id)).map(i => i.label)

  return (
    <section className="lab" aria-label="Lead lab">
      <div className="lab-head">
        <div>
          <span className="lab-kicker">Lead lab</span>
          <h3>Mix evidence to find your best-fit buyers</h3>
          <p>Pour test tubes into the flask. It keeps only the leads that have every kind of evidence you add.</p>
        </div>
        {selected.length > 0 && <button className="lab-reset" onClick={() => setSelected([])}>Empty flask</button>}
      </div>
      <div className="lab-bench">
        <div className="lab-rack">
          {INGREDIENTS.map(item => {
            const on = selected.includes(item.id)
            return (
              <button key={item.id} className={`lab-tube${on ? ' on' : ''}`} style={{ ['--liquid' as any]: item.color }}
                aria-pressed={on} draggable onDragStart={e => e.dataTransfer.setData('text/plain', item.id)}
                onClick={() => pour(item.id)} title={on ? `Remove ${item.label}` : `Pour ${item.label}`}>
                <Tube color={item.color} level={counts[item.id] / max} poured={on} pouring={pouring === item.id} />
                <strong>{item.short}</strong>
                <span>{counts[item.id]} lead{counts[item.id]===1?'':'s'}</span>
              </button>
            )
          })}
          <div className="lab-shelf" />
        </div>
        <div className={`lab-flask${dragOver ? ' over' : ''}`}
          onDragOver={e => { e.preventDefault(); setDragOver(true) }} onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); const id = e.dataTransfer.getData('text/plain'); if (id) pour(id) }}>
          <Flask color={mixColor(selected)} fill={selected.length / INGREDIENTS.length} bubbling={selected.length > 0} />
          <div className="lab-readout" aria-live="polite">
            {selected.length === 0
              ? <><b>{leads.length}</b><span>leads on the bench. Pour a tube to start.</span></>
              : <><b>{result.length}</b><span>{result.length === 1 ? 'lead has' : 'leads have'} {names.join(' + ')}</span></>}
          </div>
        </div>
        <div className="lab-results">
          {selected.length === 0 && <p className="lab-hint">Try <em>FDA filings</em> + <em>Impurity science</em> + <em>Reachable people</em>: companies filing generics, doing impurity work, with someone you can email.</p>}
          {selected.length > 0 && result.length === 0 && <p className="lab-hint">Nothing has all of these yet. Take one tube out.</p>}
          {result.slice(0, 6).map(lead => (
            <button key={String(lead.id || lead.account?.company + lead.opportunity?.molecule)} className="lab-result" onClick={() => onOpen(lead)}>
              <span className="lab-dot" style={{ background: mixColor(selected) }} />
              <span><strong>{lead.account?.company}</strong><small>{lead.opportunity?.molecule}</small></span>
              <b>{lead.opportunity?.score}</b>
            </button>
          ))}
          {result.length > 6 && <p className="lab-more">+{result.length - 6} more</p>}
        </div>
      </div>
    </section>
  )
}
