import { useEffect, useState } from 'react'
import { Bot, CheckCircle2, Clock, Copy, ExternalLink, KeyRound, Send, XCircle } from 'lucide-react'
import { supabase } from '../data/supabase'
import { formatAt, scheduleSends } from '../lib/sendSchedule'

// Instinct, the research and outreach agent, works through a few database
// functions with a revocable key (see docs/instinct-agent.md). Team members
// create keys here and approve what it finds before it reaches Contacts.

const API_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined
const PUBLIC_KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
}

function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return 'svak_agent_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function instinctSetup() {
  return `SVAK agent API (Supabase RPC over HTTPS)
Base URL: ${API_URL || '<your Supabase URL>'}/rest/v1/rpc/
Every call: POST, JSON body, headers
  apikey: ${PUBLIC_KEY || '<publishable key>'}
  Authorization: Bearer ${PUBLIC_KEY || '<publishable key>'}
  x-agent-key: <the agent key I save for you; never put it in chat>
  Content-Type: application/json

1. agent_jobs            {"p_limit": 25, "p_offset": 0, "p_region": "INTERNATIONAL"|"DOMESTIC"? (omit for all)}
   -> {region, total, offset, limit, has_more, jobs: [...]}. DOMESTIC = India; work INTERNATIONAL first. HOT/HIGH leads, fewest reachable people first:
   opportunity_id, company, domain (domain_unconfirmed = guessed from contacts' work emails), country, region,
   molecule, score, rationale, target_roles, known_contacts (contact_id, name, name_key, title,
   has_email, email_domain, linkedin, needs: [title|linkedin|email|full_name], pending_update),
   profiles_to_complete, already_submitted, open_research. Don't resubmit known people as new; complete them.
2. agent_submit_contact  {"p": {"opportunity_id", "name", "title", "department"?, "email"?, "email_source_url"?,
   "linkedin_url"?, "evidence_urls": [..at least one..], "reason", "technical_context"?,
   "company_domain"?, "company_country"?}}  (domain/country fill the company's blanks on approval)
   -> {submission_id}. Stays PENDING until a person approves it in the dashboard.
3. agent_submit_draft    {"p": {"contact_id" OR "contact_submission_id", "opportunity_id"?, "channel": "EMAIL"|"LINKEDIN",
   "linkedin_type": "NOTE"|"MESSAGE" (LinkedIn), "subject" (email), "body" (email < 4000 chars,
   LinkedIn note <= 300 characters, message <= 1000)}}
   Format: "Hi <first name>," then "Hope you're doing well." ... "Thanks,". One draft per person at a time.  Drafts that mention SVAK are refused.
   The MESSAGE after they accept: "Thank you for connecting." who we are (building a product focused on impurity
   sourcing, R&D-backed), one specific, curious question about their own work or role, and a 10-15 minute chat ask.
4. agent_approved_drafts {}  -> drafts approved by the team and not yet sent (send only these).
5. agent_log_touch       {"p": {"submission_id"? | "contact_id"? | "email"?, "opportunity_id"?, "channel": EMAIL|LINKEDIN|CALL|MEETING,
   "direction": OUTBOUND|INBOUND, "outcome": SENT|NO_REPLY|REPLIED|MEETING_BOOKED|NOT_INTERESTED|BOUNCED|WRONG_PERSON,
   "notes"?, "next_step"?, "next_step_due"? (YYYY-MM-DD)}}  Log every send and every reply.
6. agent_outreach        {"p_days": 30} -> recent touches and follow-ups due, to recommend next steps.
7. agent_usage           {}  -> {used, limit, remaining, next_slot_frees_at, pending_review, approved_unsent_drafts}.
   The cap counts submit calls (contacts, drafts, touches) over a rolling 24 hours; reads are free.
9. agent_submit_profile  {"p": {"contact_id" (from known_contacts), "title"?, "department"?, "linkedin_url"?,
   "email"?, "email_source_url"? (page that publishes it), "full_name"? (same surname: "A. Lux" -> "Alberto Lux"),
   "jtbd"?: [{"statement", "basis", "discovery_question"?, "provenance": "OBSERVED"|"INFERRED"}] (max 5),
   "problems"?: [{"problem", "context"?, "observed_date"?}] (max 5), "career"?: [{"company_name", "title",
   "start_date"?, "end_date"?}] (max 8), "education"?: [{"institution", "degree"?, "field"?, "end_date"?}] (max 4),
   "evidence_urls": [..at least one..], "reason"?}}  Completes a known person's profile. department is their
   function (Analytical R&D, QC, Regulatory CMC…). The queue's "needs" lists what is missing: title, linkedin,
   email, full_name, function, jtbd, career. A person approves it
   (they see old -> new); an approved title replaces the old one. One pending update per person; resubmitting merges.
10. agent_ledger         {"p_days": 90} -> every person you added or completed and every draft you wrote: status, what changed,
   complete or not. Check it before drafting so nobody gets a second note.
11. agent_profile_queue  {"p_limit": 25, "p_offset": 0, "p_region"?} -> {to_complete, complete, has_more, contacts: [...]}:
   EVERY visible person whose profile has gaps: analytical / QC / regulatory people first, then no title yet,
   then the rest; best leads and international first within that. Use p_limit 100. contact_id, name, title,
   linkedin, needs, company, domain, leads, found_in (where we found them, with affiliation).
12. agent_profile_skip   {"p": {"contact_id", "outcome": "NOT_FOUND"|"WRONG_PERSON"|"LEFT_COMPANY", "reason"?,
   "evidence_urls" (required for WRONG_PERSON / LEFT_COMPANY)}}  NOT_FOUND skips them for 30 days (free);
   a flag goes to Ravi. Approval hides the person, or with LEFT_COMPANY + "new_company" (and
   optional "new_company_domain", "new_title") moves them to that company instead.
13. agent_data_issues    {"p_limit": 50} -> open data problems the daily check found (wrong website, garbled company
   name, missing country, duplicate company, person at another firm, bad email).
14. agent_propose_fix    {"p": {"issue_id"? | "kind", "company_id"?, "contact_id"?, "other_company_id"?, "proposed_value"?,
   "detail", "evidence_urls": [...]}}  Propose a fix for an open issue, or report a new one instead of telling
   Ravi in chat. A website you propose is applied automatically when the daily check verifies its homepage.
8. agent_my_submissions  {"p_days": 14} -> your submissions: kind, name, channel, linkedin_type, body_length,
   status (PENDING/APPROVED/REJECTED), review_note. Check this instead of guessing what was stored.

Keep working in this order, run after run: 1) agent_profile_queue: for each person, complete the profile
(agent_submit_profile) or agent_profile_skip it; 2) when the queue is empty (or you are blocked), agent_jobs:
add new people the lead's target_roles call for (agent_submit_contact) and draft for them. Check agent_ledger to
avoid repeats.
Rules: only public professional sources; every contact needs evidence URLs; never send anything that is
not in agent_approved_drafts; LinkedIn messages are sent by Ravi by hand from the dashboard's
Send queue, which logs each send and reply (do not log those LinkedIn sends again).
Voice: never mention SVAK or any supplier. LinkedIn is discovery, not sales: ask how they source impurity
reference standards, intermediates and other materials (pharmacopeia, catalogue, custom synthesis, in-house)
and what is hardest (lead time, characterisation data, price). Short, specific to their work, no pitch. Daily cap per key: 200 submissions.`
}

type KeyRow = { id: string; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null; daily_limit: number; used?: number }

export function AgentKeys({ readOnly }: { readOnly: boolean }) {
  const [keys, setKeys] = useState<KeyRow[]>([])
  const [fresh, setFresh] = useState('')
  const [msg, setMsg] = useState('')
  const load = async () => { if (!supabase) return; const { data } = await supabase.from('agent_keys').select('id,label,created_at,last_used_at,revoked_at,daily_limit').order('created_at', { ascending: false }); const since = new Date(Date.now() - 864e5).toISOString(); const rows = await Promise.all(((data as KeyRow[]) || []).map(async k => { const { count } = await supabase!.from('agent_activity').select('id', { count: 'exact', head: true }).eq('key_id', k.id).like('action', 'submit%').gte('created_at', since); return { ...k, used: count ?? undefined } })); setKeys(rows) }
  useEffect(() => { load() }, [])
  const create = async () => {
    if (!supabase || readOnly) { setMsg('Only team members can create agent keys.'); return }
    const key = newKey()
    const { error } = await supabase.from('agent_keys').insert({ label: 'Instinct', key_hash: await sha256Hex(key) })
    if (error) { setMsg('Could not create the key: ' + error.message); return }
    setFresh(key); setMsg(''); load()
  }
  const revoke = async (id: string) => { if (!supabase || readOnly) return; await supabase.from('agent_keys').update({ revoked_at: new Date().toISOString() }).eq('id', id); load() }
  const copy = (text: string, done: string) => navigator.clipboard.writeText(text).then(() => setMsg(done), () => setMsg('Copy failed'))
  return <section className="panel settings agent-keys">
    <h3><Bot size={18}/> Instinct agent</h3>
    <p className="plain">Instinct researches people for your leads and drafts outreach. It can only use the agent functions with a key you create here. Everything it finds waits for approval on the Research page, and it only sends drafts you approved.</p>
    <div className="agent-actions">
      <button className="primary" onClick={create} disabled={readOnly}><KeyRound size={15}/> Create agent key</button>
      <button className="refresh" onClick={() => copy(instinctSetup(), 'Setup copied. Paste it to Instinct (it has no secret in it).')}><Copy size={15}/> Copy setup for Instinct</button>
    </div>
    {fresh && <div className="agent-fresh" role="status"><strong>Copy this key now. It is shown once.</strong><code>{fresh}</code>
      <div className="agent-actions"><button className="refresh" onClick={() => copy(fresh, 'Key copied. Save it through Instinct’s secure link, not in chat.')}><Copy size={15}/> Copy key</button><button className="textbtn" onClick={() => setFresh('')}>I saved it</button></div>
      <p className="muted">Give it to Instinct only through its secure save link. Never paste it into Telegram or email.</p></div>}
    {msg && <p className="muted" role="status">{msg}</p>}
    {keys.length > 0 && <div className="agent-keylist">{keys.map(k => <div className="settingrow" key={k.id}>
      <span>{k.label} · {k.used !== undefined ? `${k.used}/${k.daily_limit} submissions in the last 24h` : `cap ${k.daily_limit}/day`} · {k.last_used_at ? 'last used ' + new Date(k.last_used_at).toLocaleString() : 'never used'}</span>
      {k.revoked_at ? <b className="warn">REVOKED</b> : <button className="textbtn" disabled={readOnly} onClick={() => revoke(k.id)}>Revoke</button>}
    </div>)}</div>}
  </section>
}

type Submission = { id: string; kind: 'CONTACT' | 'DRAFT' | 'PROFILE'; person_name: string | null; payload: any; contact_id: string | null; created_at: string; companies?: { legal_name: string | null; normalized_name: string } | null }

type InboxGroup = { key: string; label: string; one: string; many: string }
const INBOX_GROUPS: InboxGroup[] = [
  { key: 'FLAG', label: 'Flags', one: 'flag', many: 'flags' },
  { key: 'PROFILE', label: 'Profile updates', one: 'profile update', many: 'profile updates' },
  { key: 'CONTACT', label: 'New people', one: 'new person', many: 'new people' },
  { key: 'DRAFT', label: 'Drafts', one: 'draft', many: 'drafts' },
]
const groupOf = (s: { kind: string; payload?: any }) => s.kind === 'PROFILE' ? (s.payload?.flag ? 'FLAG' : 'PROFILE') : s.kind

export function AgentInbox({ readOnly }: { readOnly: boolean }) {
  const [items, setItems] = useState<Submission[] | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const load = async () => {
    if (!supabase) { setItems([]); return }
    const { data, error } = await supabase.from('agent_submissions').select('id,kind,person_name,payload,contact_id,created_at,companies(legal_name,normalized_name)').eq('status', 'PENDING').order('created_at', { ascending: false }).limit(60)
    setItems(error ? [] : (data as any) || [])
  }
  useEffect(() => { load() }, [])
  const review = async (s: Submission, approve: boolean) => {
    if (!supabase || readOnly) return
    setBusy(s.id)
    const { data, error } = await supabase.rpc('review_agent_submission', { p_id: s.id, p_approve: approve, p_note: null })
    const over = Number((data as any)?.overruled || 0)
    setBusy(''); setMsg(error ? error.message : approve ? `Approved ${s.person_name || ''}.${over ? ` ${over} older suggestion${over > 1 ? 's' : ''} overruled.` : ''}` : 'Rejected.')
    load()
  }
  // Approve or reject a whole group at once. Reads every pending item of the
  // group from the database (not just the cards on screen) and reviews them one by one.
  const reviewAll = async (group: InboxGroup, approve: boolean) => {
    if (!supabase || readOnly) return
    const { data, error } = await supabase.from('agent_submissions').select('id,kind,payload,contact_id,created_at').eq('status', 'PENDING').limit(1000)
    if (error) { setMsg(error.message); return }
    // Newest first: approving a later suggestion overrules older ones for the same person, which are then skipped.
    const rows = ((data as any[]) || []).filter(r => groupOf(r) === group.key && (!approve || r.kind !== 'DRAFT' || r.contact_id))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    if (!rows.length) { setMsg(approve && group.key === 'DRAFT' ? 'Approve the people first; their drafts follow.' : 'Nothing to do.'); return }
    const what = `${rows.length} ${rows.length === 1 ? group.one : group.many}`
    if (!window.confirm(`${approve ? 'Approve' : 'Reject'} all ${what}?${approve && group.key === 'FLAG' ? ' Approving moves people to their new company when one is given, otherwise hides them.' : ''}`)) return
    let done = 0, failed = 0, overruled = 0
    setBusy('*')
    for (const r of rows) {
      const { error: e } = await supabase.rpc('review_agent_submission', { p_id: r.id, p_approve: approve, p_note: approve ? null : 'bulk reject' })
      if (e && /already reviewed/.test(e.message)) overruled++; else if (e) failed++; else done++
      setMsg(`${approve ? 'Approving' : 'Rejecting'} ${what}: ${done + failed + overruled} of ${rows.length}…`)
    }
    setBusy(''); setMsg(`${approve ? 'Approved' : 'Rejected'} ${done} ${done === 1 ? group.one : group.many}${overruled ? `; ${overruled} older ones overruled` : ''}${failed ? `; ${failed} failed` : ''}.`)
    load()
  }
  if (!items || items.length === 0) return null
  const people = items.filter(i => i.kind === 'CONTACT').length
  const profiles = items.filter(i => i.kind === 'PROFILE').length
  const counts = INBOX_GROUPS.map(g => ({ g, n: items.filter(i => groupOf(i) === g.key).length })).filter(x => x.n > 0)
  return <section className="panel agent-inbox">
    <div className="panelhead"><h3><Bot size={18}/> From Instinct</h3><span className="muted">{people} new {people === 1 ? 'person' : 'people'} · {profiles} profile {profiles === 1 ? 'update' : 'updates'} · {items.length - people - profiles} drafts to review</span></div>
    {!readOnly && <div className="bulk-bar">{counts.map(({ g, n }) => <div className="bulk-group" key={g.key}>
      <span>{g.label} <b>{n}{items.length >= 60 ? '+' : ''}</b></span>
      <button className="primary" disabled={busy !== ''} onClick={() => reviewAll(g, true)}><CheckCircle2 size={14}/> Approve all</button>
      <button className="refresh" disabled={busy !== ''} onClick={() => reviewAll(g, false)}><XCircle size={14}/> Reject all</button>
    </div>)}</div>}
    {msg && <p className="muted" role="status">{msg}</p>}
    <div className="agent-items">{items.map(s => { const p = s.payload || {}; const company = s.companies?.legal_name || s.companies?.normalized_name || ''
      return <article className={`agent-item ${s.kind.toLowerCase()}`} key={s.id}>
        <span className="agent-kind">{s.kind === 'PROFILE' ? (p.flag ? 'Flag' : 'Profile update') : s.kind === 'CONTACT' ? 'New person' : p.channel === 'LINKEDIN' ? (p.linkedin_type === 'MESSAGE' ? 'LinkedIn message' : 'LinkedIn note') : 'Email draft'}</span>
        <strong>{s.person_name}</strong>
        <span className="muted">{[s.kind === 'PROFILE' ? p.current?.title : p.title, company].filter(Boolean).join(' · ')}</span>
        {s.kind === 'PROFILE' ? <ProfileChanges p={p}/> : s.kind === 'CONTACT' ? <>
          {p.reason && <p>{p.reason}</p>}
          <div className="agent-links">{p.email && <span>{p.email}</span>}{p.linkedin_url && <a href={p.linkedin_url} target="_blank" rel="noreferrer">LinkedIn <ExternalLink size={12}/></a>}{(p.evidence_urls || []).slice(0, 4).map((u: string) => <a key={u} href={u} target="_blank" rel="noreferrer">{(() => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return 'source' } })()} <ExternalLink size={12}/></a>)}</div>
        </> : <>{p.subject && <p><b>{p.subject}</b></p>}<p className="agent-body">{p.body}</p>{!s.contact_id && <p className="muted">Approve the person first.</p>}</>}
        <div className="agent-actions"><button className="primary" disabled={readOnly || busy === s.id || busy === '*' || (s.kind === 'DRAFT' && !s.contact_id)} onClick={() => review(s, true)}><CheckCircle2 size={15}/> Approve</button><button className="refresh" disabled={readOnly || busy === s.id || busy === '*'} onClick={() => review(s, false)}><XCircle size={15}/> Reject</button></div>
      </article> })}</div>
  </section>
}

type QueueRow = { submission_id: string; contact_id: string | null; name: string; title?: string; linkedin_url?: string; company?: string; country?: string; region?: string; channel?: string; linkedin_type?: string; body?: string; subject?: string; approved_at?: string; sent_at?: string | null; reply?: string | null }
const MY_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

/** Approved drafts that Ravi sends by hand, each at a suggested time in the
 * recipient's working day, spaced apart. Logging each send and reply feeds the
 * daily outreach report (reports/outreach in the repo). */
export function SendQueue({ readOnly }: { readOnly: boolean }) {
  const [rows, setRows] = useState<QueueRow[] | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const load = async () => {
    if (!supabase) { setRows([]); return }
    const { data, error } = await supabase.rpc('team_send_queue')
    setRows(error ? [] : (data as QueueRow[]) || [])
  }
  useEffect(() => { load() }, [])
  const log = async (r: QueueRow, outcome: string) => {
    if (!supabase || readOnly) return
    setBusy(r.submission_id)
    const { error } = await supabase.rpc('team_log_send', { p_submission_id: r.submission_id, p_outcome: outcome })
    setBusy(''); setMsg(error ? error.message : outcome === 'SENT' ? `Logged: sent to ${r.name}.` : `Logged: ${outcome.toLowerCase().replace('_', ' ')} from ${r.name}.`)
    load()
  }
  const copy = async (r: QueueRow) => { await navigator.clipboard.writeText(r.body || ''); setMsg(`Copied the ${r.linkedin_type === 'MESSAGE' ? 'message' : 'note'} for ${r.name}.`) }
  if (!rows || rows.length === 0) return null
  // One card per person: a LinkedIn note first (they must connect before a message), else the oldest.
  const pending = rows.filter(r => !r.sent_at)
  const personKey = (r: QueueRow) => r.contact_id || r.name.toLowerCase()
  const firstFor = new Map<string, QueueRow>()
  for (const r of pending) {
    const k = personKey(r), cur = firstFor.get(k)
    const isNote = (x: QueueRow) => x.channel === 'LINKEDIN' && x.linkedin_type !== 'MESSAGE'
    if (!cur || (isNote(r) && !isNote(cur))) firstFor.set(k, r)
  }
  const extra = (r: QueueRow) => pending.filter(x => personKey(x) === personKey(r)).length - 1
  const unsent = scheduleSends([...firstFor.values()], new Date(), rows.filter(r => r.sent_at).map(r => new Date(r.sent_at as string)))
  const waiting = rows.filter(r => r.sent_at && !r.reply)
  const label = (r: QueueRow) => r.channel === 'EMAIL' ? 'Email' : r.linkedin_type === 'MESSAGE' ? 'LinkedIn message' : 'LinkedIn note'
  return <section className="panel agent-inbox send-queue">
    <div className="panelhead"><h3><Send size={18}/> Send queue</h3><span className="muted">{unsent.length} to send · {waiting.length} awaiting reply · you send each one yourself</span></div>
    {msg && <p className="muted" role="status">{msg}</p>}
    <div className="agent-items">{unsent.map(r => <article className="agent-item draft" key={r.submission_id}>
      <span className="agent-kind">{label(r)}</span>
      <span className="send-time"><Clock size={14}/> {formatAt(r.suggestedAt, MY_ZONE)} <span className="muted">({formatAt(r.suggestedAt, r.zone)} their time)</span></span>
      <strong>{r.name}</strong>
      <span className="muted">{[r.title, r.company].filter(Boolean).join(' · ')}</span>
      <p className="agent-body">{r.body}</p>
      {extra(r) > 0 && <span className="muted">{extra(r)} more draft{extra(r) > 1 ? 's' : ''} for {r.name.split(' ')[0]} wait until this one is sent.</span>}
      <div className="agent-actions">
        <button className="refresh" onClick={() => copy(r)}><Copy size={15}/> Copy</button>
        {r.linkedin_url && <a className="refresh" href={r.linkedin_url} target="_blank" rel="noreferrer">Open LinkedIn <ExternalLink size={13}/></a>}
        <button className="primary" disabled={readOnly || busy === r.submission_id} onClick={() => log(r, 'SENT')}><CheckCircle2 size={15}/> I sent it</button>
      </div>
    </article>)}
    {waiting.map(r => <article className="agent-item draft" key={r.submission_id}>
      <span className="agent-kind">Sent {new Date(r.sent_at as string).toLocaleDateString()}</span>
      <strong>{r.name}</strong>
      <span className="muted">{[r.title, r.company].filter(Boolean).join(' · ')}</span>
      <div className="agent-actions">
        <button className="primary" disabled={readOnly || busy === r.submission_id} onClick={() => log(r, 'REPLIED')}>Replied</button>
        <button className="refresh" disabled={readOnly || busy === r.submission_id} onClick={() => log(r, 'MEETING_BOOKED')}>Meeting</button>
        <button className="refresh" disabled={readOnly || busy === r.submission_id} onClick={() => log(r, 'NOT_INTERESTED')}>Not interested</button>
        <button className="refresh" disabled={readOnly || busy === r.submission_id} onClick={() => log(r, 'NO_REPLY')}>No reply</button>
      </div>
    </article>)}</div>
  </section>
}

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return 'source' } }

/** Old -> new for each field Instinct wants to change on a known person. */
function ProfileChanges({ p }: { p: any }) {
  const cur = p.current || {}
  if (p.flag) return <>
    <p className="profile-flag">{p.flag === 'WRONG_PERSON' ? `Wrong person for this company: approving hides ${cur.name || 'them'}.`
      : p.new_company ? `Moved to ${p.new_company}: approving moves ${cur.name || 'them'} there (added as a company if new).`
      : `Has left the company: approving hides ${cur.name || 'them'}.`}</p>
    {p.reason && <p>{p.reason}</p>}
    <div className="agent-links">{(p.evidence_urls || []).slice(0, 4).map((u: string) => <a key={u} href={u} target="_blank" rel="noreferrer">{hostOf(u)} <ExternalLink size={12}/></a>)}</div>
  </>
  const rows: [string, string | null | undefined, string | null | undefined][] = [
    ['Name', cur.name, p.full_name], ['Title', cur.title, p.title], ['Function', cur.department, p.department],
    ['LinkedIn', cur.linkedin_url, p.linkedin_url], ['Email', cur.email, p.email],
  ]
  return <>
    <dl className="profile-changes">{rows.filter(([, , next]) => next && next !== '').map(([label, before, next]) => <div key={label}>
      <dt>{label}</dt><dd>{before ? <><span className="old">{before}</span> → </> : <span className="new-tag">new</span>}<b>{label === 'LinkedIn' ? <a href={next as string} target="_blank" rel="noreferrer">{(next as string).replace(/^https?:\/\/(www\.)?linkedin\.com/, '')}</a> : next}</b>{label === 'Email' && p.email_source_url ? <span className="muted"> (published)</span> : null}</dd>
    </div>)}</dl>
    {(p.jtbd || []).length > 0 && <div className="profile-depth"><dt>Jobs to be done</dt><ul>{p.jtbd.map((j: any, i: number) => <li key={i}>{j.statement}</li>)}</ul></div>}
    {(p.problems || []).length > 0 && <div className="profile-depth"><dt>Problems</dt><ul>{p.problems.map((j: any, i: number) => <li key={i}>{j.problem}</li>)}</ul></div>}
    {(p.career || []).length > 0 && <div className="profile-depth"><dt>Career</dt><ul>{p.career.map((j: any, i: number) => <li key={i}>{[j.title, j.company_name, [j.start_date, j.end_date].filter(Boolean).map((d: string) => String(d).slice(0, 4)).join('–')].filter(Boolean).join(' · ')}</li>)}</ul></div>}
    {(p.education || []).length > 0 && <div className="profile-depth"><dt>Education</dt><ul>{p.education.map((j: any, i: number) => <li key={i}>{[j.degree, j.field, j.institution].filter(Boolean).join(', ')}</li>)}</ul></div>}
    {p.reason && <p>{p.reason}</p>}
    <div className="agent-links">{(p.evidence_urls || []).slice(0, 4).map((u: string) => <a key={u} href={u} target="_blank" rel="noreferrer">{hostOf(u)} <ExternalLink size={12}/></a>)}</div>
  </>
}

type LedgerRow = { submission_id: string; kind: string; channel?: string; linkedin_type?: string; body_length?: number; molecule?: string; sent_at?: string | null; status: string; name: string; company?: string; title?: string; linkedin_url?: string; has_email?: boolean; changed?: Record<string, [string | null, string]> | null; complete?: boolean; submitted_at: string; reviewed_at?: string | null }

/** Every person Instinct added or completed, newest first. */
export function AgentLedger() {
  const [rows, setRows] = useState<LedgerRow[] | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!supabase) { setRows([]); return }; supabase.rpc('agent_ledger', { p_days: 365 }).then(({ data, error }) => setRows(error ? [] : (data as LedgerRow[]) || [])) }, [])
  if (!rows || rows.length === 0) return null
  const approved = rows.filter(r => r.status === 'APPROVED')
  const shown = open ? rows : rows.slice(0, 8)
  return <section className="panel agent-ledger">
    <div className="panelhead"><h3><Bot size={18}/> Instinct ledger</h3><span className="muted">{approved.filter(r => r.kind === 'PROFILE').length} profiles completed · {approved.filter(r => r.kind === 'CONTACT').length} people added · {rows.filter(r => r.kind === 'DRAFT').length} drafts · {rows.filter(r => r.status === 'PENDING').length} waiting</span></div>
    <table><thead><tr><th>Person</th><th>Company</th><th>What</th><th>Filled</th><th>Status</th><th>Date</th></tr></thead><tbody>
      {shown.map(r => <tr key={r.submission_id}>
        <td><strong>{r.name}</strong>{r.title && <small className="profile-line">{r.title}</small>}</td>
        <td>{r.company}</td>
        <td>{r.kind === 'PROFILE' ? (r.changed && 'hidden' in r.changed ? 'Flag: hidden' : 'Profile update') : r.kind === 'DRAFT' ? (r.channel === 'EMAIL' ? 'Email draft' : r.linkedin_type === 'MESSAGE' ? 'LinkedIn message' : 'LinkedIn note') : 'New person'}</td>
        <td>{r.kind === 'DRAFT' ? `${r.body_length || 0} chars${r.molecule ? ' · ' + r.molecule : ''}${r.sent_at ? ' · sent' : ''}` : r.changed ? Object.keys(r.changed).join(', ') : [r.title && 'title', r.linkedin_url && 'LinkedIn', r.has_email && 'email'].filter(Boolean).join(', ')}{r.complete ? ' · complete' : ''}</td>
        <td><span className="statusbadge">{r.status.toLowerCase()}</span></td>
        <td>{new Date(r.reviewed_at || r.submitted_at).toLocaleDateString()}</td>
      </tr>)}
    </tbody></table>
    {rows.length > 8 && <button className="textbtn" onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all ${rows.length}`}</button>}
  </section>
}
