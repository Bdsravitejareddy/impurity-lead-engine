import { useEffect, useState } from 'react'
import { Bot, CheckCircle2, Copy, ExternalLink, KeyRound, XCircle } from 'lucide-react'
import { supabase } from '../data/supabase'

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
   has_email, email_domain, linkedin: skip these people), already_submitted, open_research.
2. agent_submit_contact  {"p": {"opportunity_id", "name", "title", "department"?, "email"?, "email_source_url"?,
   "linkedin_url"?, "evidence_urls": [..at least one..], "reason", "technical_context"?,
   "company_domain"?, "company_country"?}}  (domain/country fill the company's blanks on approval)
   -> {submission_id}. Stays PENDING until a person approves it in the dashboard.
3. agent_submit_draft    {"p": {"contact_id" OR "contact_submission_id", "opportunity_id"?, "channel": "EMAIL"|"LINKEDIN",
   "linkedin_type": "NOTE"|"MESSAGE" (LinkedIn), "subject" (email), "body" (email < 4000 chars,
   LinkedIn note <= 300, LinkedIn message <= 1500)}}  Drafts that mention SVAK are refused.
4. agent_approved_drafts {}  -> drafts approved by the team and not yet sent (send only these).
5. agent_log_touch       {"p": {"submission_id"? | "contact_id"? | "email"?, "opportunity_id"?, "channel": EMAIL|LINKEDIN|CALL|MEETING,
   "direction": OUTBOUND|INBOUND, "outcome": SENT|NO_REPLY|REPLIED|MEETING_BOOKED|NOT_INTERESTED|BOUNCED|WRONG_PERSON,
   "notes"?, "next_step"?, "next_step_due"? (YYYY-MM-DD)}}  Log every send and every reply.
6. agent_outreach        {"p_days": 30} -> recent touches and follow-ups due, to recommend next steps.
7. agent_usage           {}  -> {used, limit, remaining, next_slot_frees_at, pending_review, approved_unsent_drafts}.
   The cap counts submit calls (contacts, drafts, touches) over a rolling 24 hours; reads are free.
8. agent_my_submissions  {"p_days": 14} -> your submissions: kind, name, channel, linkedin_type, body_length,
   status (PENDING/APPROVED/REJECTED), review_note. Check this instead of guessing what was stored.

Rules: only public professional sources; every contact needs evidence URLs; never send anything that is
not in agent_approved_drafts; LinkedIn messages are sent by Ravi by hand.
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

type Submission = { id: string; kind: 'CONTACT' | 'DRAFT'; person_name: string | null; payload: any; contact_id: string | null; created_at: string; companies?: { legal_name: string | null; normalized_name: string } | null }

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
    const { error } = await supabase.rpc('review_agent_submission', { p_id: s.id, p_approve: approve, p_note: null })
    setBusy(''); setMsg(error ? error.message : approve ? `Approved ${s.person_name || ''}.` : 'Rejected.')
    load()
  }
  if (!items || items.length === 0) return null
  const people = items.filter(i => i.kind === 'CONTACT').length
  return <section className="panel agent-inbox">
    <div className="panelhead"><h3><Bot size={18}/> From Instinct</h3><span className="muted">{people} {people === 1 ? 'person' : 'people'} · {items.length - people} drafts to review</span></div>
    {msg && <p className="muted" role="status">{msg}</p>}
    <div className="agent-items">{items.map(s => { const p = s.payload || {}; const company = s.companies?.legal_name || s.companies?.normalized_name || ''
      return <article className={`agent-item ${s.kind.toLowerCase()}`} key={s.id}>
        <span className="agent-kind">{s.kind === 'CONTACT' ? 'New person' : p.channel === 'LINKEDIN' ? (p.linkedin_type === 'MESSAGE' ? 'LinkedIn message' : 'LinkedIn note') : 'Email draft'}</span>
        <strong>{s.person_name}</strong>
        <span className="muted">{[p.title, company].filter(Boolean).join(' · ')}</span>
        {s.kind === 'CONTACT' ? <>
          {p.reason && <p>{p.reason}</p>}
          <div className="agent-links">{p.email && <span>{p.email}</span>}{p.linkedin_url && <a href={p.linkedin_url} target="_blank" rel="noreferrer">LinkedIn <ExternalLink size={12}/></a>}{(p.evidence_urls || []).slice(0, 4).map((u: string) => <a key={u} href={u} target="_blank" rel="noreferrer">{(() => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return 'source' } })()} <ExternalLink size={12}/></a>)}</div>
        </> : <>{p.subject && <p><b>{p.subject}</b></p>}<p className="agent-body">{p.body}</p>{!s.contact_id && <p className="muted">Approve the person first.</p>}</>}
        <div className="agent-actions"><button className="primary" disabled={readOnly || busy === s.id || (s.kind === 'DRAFT' && !s.contact_id)} onClick={() => review(s, true)}><CheckCircle2 size={15}/> Approve</button><button className="refresh" disabled={readOnly || busy === s.id} onClick={() => review(s, false)}><XCircle size={15}/> Reject</button></div>
      </article> })}</div>
  </section>
}
