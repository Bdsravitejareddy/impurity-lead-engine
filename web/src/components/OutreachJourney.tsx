import React, { useEffect, useState } from 'react'
import { supabase } from '../data/supabase'
import { isGuestEmail } from '../lib/guest'
import { CHANNELS, OUTCOMES, OUTCOME_LABELS, deleteTouch, loadTouches, logTouch, summarizeTouches, type Touch } from '../data/outreachStore'

type LeadOption = { company: string; molecule: string }

const label = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replaceAll('_', ' ')
const formatDate = (value: string | null | undefined) => value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
const daysAgo = (value: string | null) => {
  if (!value) return null
  const days = Math.floor((Date.now() - Date.parse(value)) / 86_400_000)
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
}
const today = () => new Date().toISOString().slice(0, 10)

const blankForm = { channel: 'EMAIL', direction: 'OUTBOUND', outcome: 'SENT', occurred_on: today(), lead: '', notes: '', next_step: '', next_step_due: '' }

/** A contact's outreach journey: how often they were reached, how, and what came of it. */
export default function OutreachJourney({ contactId, leads }: { contactId?: string; leads: LeadOption[] }) {
  const [touches, setTouches] = useState<Touch[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [readOnly, setReadOnly] = useState(true)
  const [form, setForm] = useState(blankForm)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    if (!supabase || !contactId) { setStatus('unavailable'); return }
    supabase.auth.getUser().then(({ data }) => { if (active) setReadOnly(!data.user || isGuestEmail(data.user.email)) })
    loadTouches(contactId).then(rows => { if (active) { setTouches(rows); setStatus('ready') } }).catch(() => { if (active) setStatus('unavailable') })
    return () => { active = false }
  }, [contactId])

  const summary = summarizeTouches(touches)
  const set = (field: keyof typeof blankForm) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [field]: event.target.value })

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!contactId) return
    setBusy(true); setMessage('')
    try {
      const lead = leads.find(item => `${item.company}|${item.molecule}` === form.lead) || null
      const { touch, stage } = await logTouch({
        contact_id: contactId,
        channel: form.channel,
        direction: form.direction as Touch['direction'],
        outcome: form.outcome,
        notes: form.notes.trim() || null,
        next_step: form.next_step.trim() || null,
        next_step_due: form.next_step_due || null,
        // Noon keeps the chosen calendar day in every time zone.
        occurred_at: new Date(`${form.occurred_on}T12:00:00`).toISOString(),
        lead,
      })
      setTouches([touch, ...touches])
      setForm({ ...blankForm, occurred_on: today() })
      setOpen(false)
      setMessage(stage && lead ? `Touch logged. ${lead.company} · ${lead.molecule} moved to ${stage}.` : 'Touch logged.')
    } catch (error) {
      setMessage(`Could not log the touch: ${error instanceof Error ? error.message : 'unknown error'}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (touch: Touch) => {
    if (readOnly) return
    try {
      await deleteTouch(touch.id)
      setTouches(touches.filter(item => item.id !== touch.id))
      setMessage('Touch removed.')
    } catch (error) {
      setMessage(`Could not remove the touch: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
  }

  return <section className="panel outreach-journey">
    <div className="panelhead">
      <div><h3>Outreach journey</h3><span className="muted">Every email, call and meeting with this person, newest first</span></div>
      {!readOnly && status === 'ready' && <button type="button" className="primary" onClick={() => setOpen(!open)}>{open ? 'Cancel' : 'Log a touch'}</button>}
    </div>
    <div className="contact-metrics outreach-summary">
      <div><strong>{summary.touches}</strong><span>TOUCHES</span></div>
      <div><strong>{summary.responses}</strong><span>RESPONSES</span></div>
      <div><strong>{summary.lastTouchAt ? daysAgo(summary.lastTouchAt) : 'Never'}</strong><span>LAST CONTACTED{summary.lastChannel ? ` · ${summary.lastChannel}` : ''}</span></div>
      <div><strong>{summary.lastOutcome ? OUTCOME_LABELS[summary.lastOutcome] || label(summary.lastOutcome) : '—'}</strong><span>LAST OUTCOME</span></div>
      <div><strong>{summary.nextStepDue ? formatDate(summary.nextStepDue) : '—'}</strong><span>{summary.nextStep ? `NEXT: ${summary.nextStep}` : 'NEXT STEP'}</span></div>
    </div>
    {message && <p className="muted" role="status">{message}</p>}
    {open && <form className="outreach-form" onSubmit={submit}>
      <label>Channel<select value={form.channel} onChange={set('channel')}>{CHANNELS.map(value => <option key={value} value={value}>{label(value)}</option>)}</select></label>
      <label>Direction<select value={form.direction} onChange={set('direction')}><option value="OUTBOUND">We reached out</option><option value="INBOUND">They reached us</option></select></label>
      <label>Outcome<select value={form.outcome} onChange={set('outcome')}>{OUTCOMES.map(value => <option key={value} value={value}>{OUTCOME_LABELS[value]}</option>)}</select></label>
      <label>Date<input type="date" value={form.occurred_on} max={today()} onChange={set('occurred_on')} required /></label>
      <label className="wide">About lead<select value={form.lead} onChange={set('lead')}><option value="">General relationship</option>{leads.map(item => <option key={`${item.company}|${item.molecule}`} value={`${item.company}|${item.molecule}`}>{item.company} · {item.molecule}</option>)}</select></label>
      <label className="wide">Notes<textarea rows={3} value={form.notes} onChange={set('notes')} placeholder="What was said or sent" /></label>
      <label>Next step<input value={form.next_step} onChange={set('next_step')} placeholder="e.g. Follow-up call" /></label>
      <label>Due<input type="date" value={form.next_step_due} onChange={set('next_step_due')} /></label>
      <div className="outreach-form-actions"><button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save touch'}</button></div>
    </form>}
    {status === 'loading' && <p className="muted">Loading outreach…</p>}
    {status === 'unavailable' && <p className="muted">Outreach history is unavailable here (it needs the live database).</p>}
    {status === 'ready' && !touches.length && <p className="muted">Not contacted yet.{readOnly ? '' : ' Log the first touch when you reach out.'}</p>}
    {touches.map(touch => <div className="timeline-item outreach-touch" key={touch.id}>
      <div className="evidencedate">{formatDate(touch.occurred_at)}</div>
      <div>
        <strong>{label(touch.channel)} · {touch.direction === 'INBOUND' ? 'they reached us' : 'we reached out'} · <span className={`outcome-${touch.outcome.toLowerCase()}`}>{OUTCOME_LABELS[touch.outcome] || label(touch.outcome)}</span></strong>
        {touch.pipeline_key && <small>About {touch.pipeline_key.replace('|', ' · ')}</small>}
        {touch.notes && <p>{touch.notes}</p>}
        {touch.next_step && <small>Next: {touch.next_step}{touch.next_step_due ? ` by ${formatDate(touch.next_step_due)}` : ''}</small>}
        <small>{touch.logged_by ? `Logged by ${touch.logged_by}` : ''}</small>
      </div>
      {!readOnly && <button type="button" className="textbtn" onClick={() => remove(touch)} aria-label="Remove this touch">Remove</button>}
    </div>)}
  </section>
}
