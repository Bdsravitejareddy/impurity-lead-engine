// Usage: how the dashboard is used: visitors (signed-in account, or IP address),
// sessions, time on each page, clicks and each session's journey. Team members only.
import { useEffect, useState } from 'react'

export const formatDuration = (ms: number) => {
  const s = Math.round((Number(ms) || 0) / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}
const when = (t: string) => t ? new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
/** "Chrome on Mac" from a user agent. */
export const deviceName = (ua?: string | null) => {
  if (!ua) return '—'
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

export function UsagePage({ db, pageName }: { db: any; pageName: (path: string) => string }) {
  const [days, setDays] = useState(30)
  const [report, setReport] = useState<any>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setError('')
    Promise.resolve(db.rpc('usage_report', { p_days: days })).then(({ data, error }: any) => {
      if (!live) return
      if (error) setError(error.message)
      else if (!data) setError('Only team members can see usage.')
      else setReport(data)
    }).catch((e: any) => live && setError(String(e?.message || e)))
    return () => { live = false }
  }, [db, days])
  const t = report?.totals || {}
  const daily: any[] = report?.daily || []
  const peak = Math.max(1, ...daily.map(d => d.sessions))
  return <div className="content usage">
    <div className="toolbar"><div className="filter-group" aria-label="Period"><span className="filter-label">Period</span>
      {[7, 30, 90].map(d => <button key={d} type="button" className={`filter-button ${days === d ? 'selected' : ''}`} onClick={() => setDays(d)}>{d} days</button>)}</div>
      <span className="muted">A visitor is their signed-in account, or their IP address when not signed in. Typed text is never recorded.</span></div>
    {error && <section className="panel"><p className="muted">{error}</p></section>}
    {report && <>
      <section className="kpis">
        {([['Visitors', t.visitors], ['Sessions', t.sessions], ['Avg active time / session', formatDuration(t.avg_session_ms)], ['Pages / session', t.pages_per_session], ['Single-page sessions', `${t.single_page_share ?? 0}%`], ['Clicks', t.clicks]] as [string, any][])
          .map(([label, value]) => <div className="kpi" key={label}><span>{label}</span><b>{value ?? 0}</b></div>)}
      </section>
      <section className="panel"><div className="panelhead"><h3>Sessions per day</h3><span className="muted">India time</span></div>
        {daily.length ? <div className="usage-days">{daily.map(d => <div key={d.day} className="usage-day" title={`${d.day}: ${d.sessions} sessions, ${d.visitors} visitors, ${formatDuration(d.active_ms)} active`}>
          <i style={{ height: `${Math.max(4, (d.sessions / peak) * 100)}%` }} /><small>{d.day.slice(5)}</small></div>)}</div> : <p className="muted">No visits yet.</p>}
      </section>
      <section className="panel tablepanel"><div className="panelhead"><h3>Visitors</h3></div>
        <table><thead><tr><th>Visitor</th><th>IP addresses</th><th>Sessions</th><th>Active time</th><th>Pages</th><th>Clicks</th><th>First seen</th><th>Last seen</th></tr></thead>
          <tbody>{(report.visitors || []).map((v: any) => <tr key={v.visitor}><td><strong>{v.visitor}</strong><small>{v.signed_in ? 'Signed in' : 'Not signed in'}</small></td><td>{(v.ips || []).join(', ') || '—'}</td><td>{v.sessions}</td><td>{formatDuration(v.active_ms)}</td><td>{v.page_views}</td><td>{v.clicks}</td><td>{when(v.first_seen)}</td><td>{when(v.last_seen)}</td></tr>)}</tbody></table>
      </section>
      <div className="usage-two">
        <section className="panel tablepanel"><div className="panelhead"><h3>Pages</h3><span className="muted">Time counts only while the tab is open and in use</span></div>
          <table><thead><tr><th>Page</th><th>Views</th><th>Avg time</th><th>Total time</th></tr></thead>
            <tbody>{(report.pages || []).map((p: any) => <tr key={p.page}><td>{pageName(p.page)}</td><td>{p.views}</td><td>{formatDuration(p.avg_ms)}</td><td>{formatDuration(p.total_ms)}</td></tr>)}</tbody></table>
        </section>
        <section className="panel tablepanel"><div className="panelhead"><h3>Most clicked</h3></div>
          <table><thead><tr><th>Clicked</th><th>On page</th><th>Clicks</th></tr></thead>
            <tbody>{(report.clicks || []).map((c: any, i: number) => <tr key={i}><td>{c.label}</td><td>{pageName(c.page)}</td><td>{c.count}</td></tr>)}</tbody></table>
        </section>
      </div>
      <section className="panel tablepanel"><div className="panelhead"><h3>Recent sessions</h3><span className="muted">Click a session to see its journey</span></div>
        <table><thead><tr><th>Started</th><th>Visitor</th><th>Device</th><th>Active time</th><th>Pages</th><th>Clicks</th></tr></thead>
          <tbody>{(report.sessions || []).flatMap((s: any) => {
            const rows = [<tr key={s.id} className="clickable-row" onClick={() => setOpen(open === s.id ? null : s.id)}><td>{when(s.started_at)}</td><td><strong>{s.visitor}</strong>{s.ip && s.ip !== s.visitor && <small>{s.ip}</small>}</td><td>{deviceName(s.device)}</td><td>{formatDuration(s.active_ms)}</td><td>{s.page_views}</td><td>{s.clicks}</td></tr>]
            if (open === s.id) rows.push(<tr key={s.id + '-j'} className="usage-journey-row"><td colSpan={6}><ol className="usage-journey">{journey(s.journey || []).map((step, i) =>
              <li key={i} className={step.kind}><span className="muted">{new Date(step.t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                {step.kind === 'PAGE_VIEW' ? <><b>{pageName(step.path)}</b>{step.ms ? <em> · {formatDuration(step.ms)}</em> : null}</> : <>Clicked <b>{step.label}</b></>}</li>)}</ol></td></tr>)
            return rows
          })}</tbody></table>
      </section>
    </>}
  </div>
}

/** A session's events as steps: each page view with the time spent on it, and clicks in between. */
export function journey(events: any[]): { kind: string; path: string; label?: string; ms?: number; t: string }[] {
  const steps: any[] = []
  for (const e of events) {
    if (e.kind === 'PAGE_VIEW') steps.push({ kind: 'PAGE_VIEW', path: e.path, t: e.t, ms: 0 })
    else if (e.kind === 'CLICK') steps.push({ kind: 'CLICK', path: e.path, label: e.label, t: e.t })
    else if (e.kind === 'PAGE_TIME') {
      const page = [...steps].reverse().find(s => s.kind === 'PAGE_VIEW' && s.path === e.path)
      if (page) page.ms += e.ms || 0
    }
  }
  return steps
}
