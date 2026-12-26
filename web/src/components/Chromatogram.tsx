import { useMemo, useState } from 'react'
import { buildChromatogram, tracePath, windowLabel, type ChromFilter } from '../lib/chromatogram'
import { VERDICT_TEXT, type LeadAnalysis } from '../lib/leadAnalysis'
import { bestContact } from '../lib/today'

const W = 1000, H = 260, BASE = 230, TOP = 36
const FILTERS: [ChromFilter, string][] = [['all', 'All leads'], ['pursue', 'Pursue'], ['fda', 'Has FDA filing']]

export default function Chromatogram({ leads, analyses, onOpen }: { leads: any[]; analyses: LeadAnalysis[]; onOpen: (lead: any) => void }) {
  const [filter, setFilter] = useState<ChromFilter>('all')
  const [picked, setPicked] = useState('')
  const { peaks, windowDays } = useMemo(() => buildChromatogram(leads, filter, analyses), [leads, filter, analyses])
  const trace = useMemo(() => tracePath(peaks, W, H, BASE, TOP), [peaks])
  const best = peaks.reduce<typeof peaks[number] | null>((top, p) => (!top || p.score > top.score ? p : top), null)
  const sel = peaks.find(p => p.key === picked) || best
  const analysis = sel ? analyses.find(a => a.opportunity_id === sel.lead.id) : undefined
  const contact = sel ? bestContact(sel.lead) : null

  return <section className="chrom panel" aria-label="Lead chromatogram">
    <div className="chrom-head">
      <div><h3>Lead chromatogram</h3><p className="muted">Each peak is a lead. Taller scores higher, further right has newer evidence. Click a peak.</p></div>
      <div className="chrom-filters" role="group" aria-label="Filter peaks">
        {FILTERS.map(([id, label]) => <button key={id} className={filter === id ? 'pill on' : 'pill'} aria-pressed={filter === id} onClick={() => { setFilter(id); setPicked('') }}>{label}</button>)}
      </div>
    </div>
    <div className="chrom-plot">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="chrom-trace" x1="0" y1="0" x2={W} y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#F29A74"/><stop offset=".5" stopColor="#D96BD0"/><stop offset="1" stopColor="#6B4FE0"/></linearGradient>
          <linearGradient id="chrom-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#C08BF2" stopOpacity=".32"/><stop offset="1" stopColor="#C08BF2" stopOpacity="0"/></linearGradient>
        </defs>
        <line x1="0" y1={BASE} x2={W} y2={BASE} className="chrom-base"/>
        <line x1="0" y1={(BASE + TOP) / 2} x2={W} y2={(BASE + TOP) / 2} className="chrom-grid"/>
        <path d={`${trace} L${W} ${BASE} L0 ${BASE} Z`} fill="url(#chrom-fill)"/>
        <path d={trace} fill="none" stroke="url(#chrom-trace)" strokeWidth="3" vectorEffect="non-scaling-stroke"/>
      </svg>
      {peaks.map(p => <button key={p.key} className={sel?.key === p.key ? 'chrom-peak on' : 'chrom-peak'}
        style={{ left: `${p.x * 100}%`, top: `${((BASE - p.y * (BASE - TOP)) / H) * 100}%` }}
        aria-label={`${p.lead.account?.company}, ${p.lead.opportunity?.molecule}, score ${p.score}`} aria-pressed={sel?.key === p.key}
        onClick={() => setPicked(p.key)}><i/></button>)}
      <span className="chrom-axis left">{windowLabel(windowDays)}</span><span className="chrom-axis right">today</span>
      {!peaks.length && <p className="chrom-empty muted">No dated leads for this filter yet.</p>}
    </div>
    {sel && <div className="chrom-pick">
      <div className="chrom-pick-main">
        <div className="chrom-pick-title"><strong>{sel.lead.account?.company}</strong><span>{sel.lead.opportunity?.molecule}</span>
          {analysis && <span className={`verdict verdict-${analysis.verdict.toLowerCase()}`}>{VERDICT_TEXT[analysis.verdict]}</span>}</div>
        <p>{analysis?.why_now || sel.lead.why_svak?.why_now || sel.lead.opportunity?.technical_relevance || 'Open the dossier for the evidence.'}</p>
      </div>
      <div className="chrom-pick-contact"><span className="muted">Best contact</span><strong>{contact ? `${contact.name}${contact.title ? ` · ${contact.title}` : ''}` : 'Research needed'}</strong></div>
      <div className="chrom-pick-score"><b>{sel.score}</b><button className="primary" onClick={() => onOpen(sel.lead)}>Open dossier</button></div>
    </div>}
  </section>
}
