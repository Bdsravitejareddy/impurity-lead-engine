import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Menu } from 'lucide-react'
import { buildToday } from '../lib/today'

// The front door ("/"): what Lead Intelligence does, this morning's numbers,
// and one way in. Layout and look follow the Aura design.
const NAV: [string, string][] = [['today', 'Today'], ['opportunities', 'Leads'], ['contacts', 'People'], ['buyers', 'Find buyers']]
const SOURCES = ['FDA filings', 'Trials', 'Papers', 'Patents', 'Company news']

function useIstClock() {
  const fmt = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
  const [time, setTime] = useState(fmt)
  useEffect(() => { const t = window.setInterval(() => setTime(fmt()), 15000); return () => window.clearInterval(t) }, [])
  return time
}

function Bottle({ label }: { label: string }) {
  return <svg className="landing-bottle" viewBox="0 0 260 560" role="img" aria-label="A bottle of SVAK reference standard">
    <defs>
      <linearGradient id="lb-liquid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#B9A4FF"/><stop offset=".55" stopColor="#E59AD8"/><stop offset="1" stopColor="#F7B48E"/></linearGradient>
      <linearGradient id="lb-glass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity=".75"/><stop offset=".5" stopColor="#fff" stopOpacity=".35"/><stop offset="1" stopColor="#fff" stopOpacity=".7"/></linearGradient>
      <linearGradient id="lb-cap" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#2A1E5C"/><stop offset=".45" stopColor="#5B4BB8"/><stop offset="1" stopColor="#2A1E5C"/></linearGradient>
      <clipPath id="lb-body"><path d="M78 92h104v44c0 14 52 30 52 74v300c0 22-16 34-38 34H64c-22 0-38-12-38-34V210c0-44 52-60 52-74z"/></clipPath>
    </defs>
    <ellipse cx="130" cy="552" rx="104" ry="9" fill="#5B3FD0" opacity=".14"/>
    <g clipPath="url(#lb-body)">
      <rect x="0" y="0" width="260" height="560" fill="url(#lb-glass)"/>
      <g className="landing-liquid">
        <path d="M0 300 Q65 286 130 296 T260 292 V560 H0z" fill="url(#lb-liquid)">
          <animate attributeName="d" dur="6s" repeatCount="indefinite" values="M0 300 Q65 286 130 296 T260 292 V560 H0z;M0 294 Q65 306 130 292 T260 300 V560 H0z;M0 300 Q65 286 130 296 T260 292 V560 H0z"/>
        </path>
        {[[86, 470, 5, 7], [150, 420, 3.5, 9], [176, 500, 5.5, 6], [112, 520, 3, 8], [70, 400, 2.5, 10]].map(([x, y, r, d], i) =>
          <circle key={i} cx={x} cy={y} r={r} fill="#fff" opacity=".75"><animate attributeName="cy" values={`${y};310;${y}`} dur={`${d}s`} repeatCount="indefinite"/><animate attributeName="opacity" values=".8;0;.8" dur={`${d}s`} repeatCount="indefinite"/></circle>)}
      </g>
      <rect x="34" y="200" width="9" height="300" rx="4.5" fill="#fff" opacity=".55"/>
      <rect x="214" y="220" width="5" height="210" rx="2.5" fill="#fff" opacity=".4"/>
    </g>
    <path d="M78 92h104v44c0 14 52 30 52 74v300c0 22-16 34-38 34H64c-22 0-38-12-38-34V210c0-44 52-60 52-74z" fill="none" stroke="#fff" strokeWidth="3" opacity=".9"/>
    <rect x="62" y="10" width="136" height="84" rx="14" fill="url(#lb-cap)"/>
    <rect x="74" y="22" width="8" height="54" rx="4" fill="#fff" opacity=".25"/>
    <rect x="62" y="72" width="136" height="7" fill="#fff" opacity=".12"/>
    <g transform="translate(52 205)">
      <rect width="104" height="62" rx="8" fill="#fff" opacity=".92"/>
      <text x="10" y="20" className="landing-label strong">SVAK · RS-0412</text>
      <text x="10" y="38" className="landing-label">{label.split('·')[0].trim()}</text>
      <text x="10" y="52" className="landing-label">{label.includes('·') ? label.split('·').slice(1).join('·').trim() : '10 mg'}</text>
    </g>
  </svg>
}

export default function Landing({ leads, setPage }: { leads: any[]; setPage: (page: string) => void }) {
  const time = useIstClock()
  const today = useMemo(() => buildToday(leads, []), [leads])
  const read = leads.length
  const pursue = today.pursue.length
  const feature = today.pursue[0]?.lead?.opportunity?.molecule as string | undefined
  return <div className="landing">
    <header className="landing-top">
      <img className="landing-logo" src="/svak-logo.svg" alt="SVAK Life Sciences"/>
      <nav aria-label="Main">{NAV.map(([page, label]) => <button key={page} type="button" onClick={() => setPage(page)}>{label}</button>)}</nav>
      <div className="landing-meta"><span>Hyderabad, IN<br/>{time} IST</span><button type="button" className="landing-menu" aria-label="Open the app" onClick={() => setPage('today')}><Menu size={26}/></button></div>
    </header>
    <section className="landing-hero">
      <div className="landing-copy">
        <h1>PURE<br/>SIGNAL</h1>
        <p>SVAK Lead Intelligence finds the pharma teams that need impurity standards, before they start looking.</p>
        <button type="button" className="landing-cta" onClick={() => setPage('today')}>OPEN TODAY <ArrowRight size={18}/></button>
      </div>
      <div className="landing-art" aria-hidden={false}>
        <Bottle label={feature ? `${feature.length > 22 ? feature.slice(0, 21) + '…' : feature} · 10 mg` : 'N-nitroso sitagliptin · 10 mg'}/>
      </div>
      <div className="landing-side">
        <strong>{read ? `${read} leads` : 'Leads'} read this morning from FDA filings, trials, papers and company news.</strong>
        <p>Every lead is scored, checked by Claude and paired with the right chemist or buyer, with a one-line profile and a ready email. You decide who hears from SVAK today.</p>
      </div>
    </section>
    <footer className="landing-foot">
      <div className="landing-chips">{SOURCES.map(s => <span key={s}>{s}</span>)}<span>8 sources</span></div>
      <button type="button" className="landing-pursue" onClick={() => setPage('today')}>
        <svg viewBox="0 0 90 34" aria-hidden="true"><path d="M2 28 H22 C28 28 28 4 33 4 S38 28 44 28 C49 28 50 8 55 8 S60 28 66 28 H88" fill="none" stroke="#E79BD9" strokeWidth="2"/></svg>
        <span><b>{pursue} to pursue</b><small>this morning’s run</small></span>
      </button>
    </footer>
  </div>
}
