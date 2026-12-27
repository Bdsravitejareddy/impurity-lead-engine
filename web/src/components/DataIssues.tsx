import { useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, ShieldCheck, XCircle } from 'lucide-react'
import { supabase } from '../data/supabase'

// Data fixes: problems the daily data-quality guard found or Instinct reported
// (a wrong website, a garbled company name, a duplicate company, a person at
// the wrong firm). Proposed fixes are one click; open ones take a typed value.
// Websites that the guard verified against the homepage are fixed on their own.

type Issue = {
  id: string; kind: string; status: string; source: string; current_value: string | null; proposed_value: string | null
  detail: string | null; evidence_urls: string[] | null; created_at: string; resolved_at: string | null
  company: { legal_name: string | null; normalized_name: string } | null
  other: { legal_name: string | null; normalized_name: string } | null
  contact: { display_name: string } | null
}

const LABEL: Record<string, string> = {
  COMPANY_NAME: 'Company name', COMPANY_DOMAIN: 'Website', COMPANY_COUNTRY: 'Country', DUPLICATE_COMPANY: 'Duplicate company',
  CONTACT_WRONG_COMPANY: 'Person at another firm', CONTACT_EMAIL: 'Email', OTHER: 'Other',
}
const TYPED = new Set(['COMPANY_NAME', 'COMPANY_DOMAIN', 'COMPANY_COUNTRY'])
const nameOf = (c: Issue['company']) => c?.legal_name || c?.normalized_name || ''
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return 'source' } }

export function DataIssues({ readOnly }: { readOnly: boolean }) {
  const [rows, setRows] = useState<Issue[] | null>(null)
  const [fixedThisWeek, setFixedThisWeek] = useState(0)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [open, setOpen] = useState(false)
  const load = async () => {
    if (!supabase) { setRows([]); return }
    const cols = 'id,kind,status,source,current_value,proposed_value,detail,evidence_urls,created_at,resolved_at,company:companies!data_issues_company_id_fkey(legal_name,normalized_name),other:companies!data_issues_other_company_id_fkey(legal_name,normalized_name),contact:contacts(display_name)'
    const [live, done] = await Promise.all([
      supabase.from('data_issues').select(cols).in('status', ['PROPOSED', 'OPEN']).order('status', { ascending: false }).order('created_at', { ascending: false }).limit(100),
      supabase.from('data_issues').select('id', { count: 'exact', head: true }).in('status', ['AUTO_FIXED', 'FIXED']).gte('resolved_at', new Date(Date.now() - 7 * 86_400_000).toISOString()),
    ])
    setRows(live.error ? [] : (live.data as any) || [])
    setFixedThisWeek(done.count || 0)
  }
  useEffect(() => { load() }, [])
  const review = async (r: Issue, approve: boolean) => {
    if (!supabase || readOnly) return
    setBusy(r.id)
    const { data, error } = await supabase.rpc('review_data_issue', { p_id: r.id, p_approve: approve, p_proposed_value: typed[r.id] || null })
    const over = Number((data as any)?.overruled || 0)
    setBusy(''); setMsg(error ? error.message : approve ? `Fixed: ${LABEL[r.kind]} for ${nameOf(r.company) || r.contact?.display_name}.${over ? ` ${over} older suggestion${over > 1 ? 's' : ''} overruled.` : ''}` : 'Dismissed; it will not be raised again.')
    load()
  }
  // Approve every proposed fix, or dismiss every open and proposed issue, in one go.
  const reviewAll = async (approve: boolean) => {
    if (!supabase || readOnly) return
    const { data, error } = await supabase.from('data_issues').select('id,kind,proposed_value,other_company_id,created_at').in('status', approve ? ['PROPOSED'] : ['PROPOSED', 'OPEN']).limit(1000)
    if (error) { setMsg(error.message); return }
    // Bulk approval never hides a person: one with no new company is left for a one-by-one decision.
    // Newest first: approving a later fix overrules older ones for the same thing, which are then skipped.
    const ids = ((data as { id: string; kind: string; proposed_value: string | null; other_company_id: string | null; created_at: string }[]) || [])
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .filter(r => !approve || r.kind !== 'CONTACT_WRONG_COMPANY' || r.proposed_value || r.other_company_id).map(r => r.id)
    if (!ids.length) { setMsg('Nothing to do.'); return }
    if (!window.confirm(approve ? `Apply all ${ids.length} proposed fixes?` : `Dismiss all ${ids.length} issues? Dismissed issues are not raised again.`)) return
    let done = 0, failed = 0, overruled = 0
    setBusy('*')
    for (const id of ids) {
      const { error: e } = await supabase.rpc('review_data_issue', { p_id: id, p_approve: approve, p_proposed_value: null })
      if (e && /already resolved/.test(e.message)) overruled++; else if (e) failed++; else done++
      setMsg(`${approve ? 'Applying' : 'Dismissing'}: ${done + failed + overruled} of ${ids.length}…`)
    }
    setBusy(''); setMsg(`${approve ? 'Applied' : 'Dismissed'} ${done}${overruled ? `; ${overruled} older ones overruled` : ''}${failed ? `; ${failed} failed` : ''}.`)
    load()
  }
  if (!rows || (rows.length === 0 && fixedThisWeek === 0)) return null
  const proposed = rows.filter(r => r.status === 'PROPOSED').length
  const shown = open ? rows : rows.slice(0, 6)
  return <section className="panel agent-inbox data-issues">
    <div className="panelhead"><h3><ShieldCheck size={18}/> Data fixes</h3><span className="muted">{proposed} ready to approve · {rows.length - proposed} open · {fixedThisWeek} fixed this week</span></div>
    {!readOnly && rows.length > 0 && <div className="bulk-bar"><div className="bulk-group">
      <span>All issues</span>
      <button className="primary" disabled={busy !== '' || proposed === 0} onClick={() => reviewAll(true)}><CheckCircle2 size={14}/> Approve all {proposed} proposed</button>
      <button className="refresh" disabled={busy !== ''} onClick={() => reviewAll(false)}><XCircle size={14}/> Dismiss all</button>
    </div></div>}
    {msg && <p className="muted" role="status">{msg}</p>}
    {rows.length === 0 ? <p className="muted">Nothing waiting. The daily check fixed {fixedThisWeek} this week.</p> :
    <div className="agent-items">{shown.map(r => {
      const subject = r.kind.startsWith('CONTACT') ? `${r.contact?.display_name || 'Contact'} · ${nameOf(r.company)}` : nameOf(r.company)
      const needsValue = r.status === 'OPEN' && TYPED.has(r.kind) && !r.proposed_value
      const moveTo = r.kind === 'CONTACT_WRONG_COMPANY' ? (typed[r.id] || '').trim() || nameOf(r.other) || r.proposed_value || '' : ''
      return <article className="agent-item" key={r.id}>
        <span className="agent-kind">{LABEL[r.kind] || r.kind}{r.status === 'PROPOSED' ? ` · proposed by ${r.source === 'INSTINCT' ? 'Instinct' : 'the daily check'}` : ' · found by the daily check'}</span>
        <strong>{subject}</strong>
        {r.kind === 'DUPLICATE_COMPANY' ? <p>Merge into <b>{nameOf(r.other)}</b></p>
          : r.kind === 'CONTACT_WRONG_COMPANY' ? (moveTo
            ? <p>No longer at {nameOf(r.company)}. Move them to <b>{moveTo}</b> (added as a company if new).</p>
            : <p>Not at {nameOf(r.company)}. Type their new company to move them; leave it empty to hide them.</p>)
          : <p><span className="old-value">{r.current_value || 'empty'}</span> → <b>{r.proposed_value === '' ? 'clear it' : r.proposed_value || '?'}</b></p>}
        {r.detail && <p className="muted">{r.detail}</p>}
        {(r.evidence_urls || []).length > 0 && <div className="agent-links">{(r.evidence_urls || []).slice(0, 4).map(u => <a key={u} href={u} target="_blank" rel="noreferrer">{hostOf(u)} <ExternalLink size={12}/></a>)}</div>}
        {r.kind === 'CONTACT_WRONG_COMPANY' && !r.other && <input className="fix-input" placeholder={r.proposed_value ? `New company: ${r.proposed_value}` : 'New company (empty = hide)'} value={typed[r.id] || ''} onChange={e => setTyped({ ...typed, [r.id]: e.target.value })} disabled={readOnly}/>}
        {needsValue && <input className="fix-input" placeholder={`Correct ${LABEL[r.kind].toLowerCase()}`} value={typed[r.id] || ''} onChange={e => setTyped({ ...typed, [r.id]: e.target.value })} disabled={readOnly}/>}
        <div className="agent-actions">
          <button className="primary" disabled={readOnly || busy === r.id || busy === '*' || (needsValue && !typed[r.id])} onClick={() => review(r, true)}><CheckCircle2 size={15}/> {r.kind === 'DUPLICATE_COMPANY' ? 'Merge' : r.kind === 'CONTACT_WRONG_COMPANY' ? (moveTo ? 'Move' : 'Hide') : 'Fix'}</button>
          <button className="refresh" disabled={readOnly || busy === r.id || busy === '*'} onClick={() => review(r, false)}><XCircle size={15}/> Dismiss</button>
        </div>
      </article>
    })}</div>}
    {rows.length > 6 && <button className="textbtn" onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all ${rows.length}`}</button>}
  </section>
}
