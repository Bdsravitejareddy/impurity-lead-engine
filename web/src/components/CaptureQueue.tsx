// Background saver for clipboard captures. A paste on a contact page only stores
// the copied text (QUEUED); this worker, running in any open dashboard tab of a
// team member, claims captures one at a time, reads them, records conflicts with
// what is already saved, and saves them, so you can paste several profiles in a
// row without waiting. Shows "Saving N profiles…" in the header while it works.
import { useEffect, useRef, useState } from 'react'
import { activityFromClipboard, profileFromBio, profileFromClipboard, cleanLinkedInCopy, bioText, linkedinUrlIn } from '../lib/clipboardProfile'
import { findConflicts, sourceName } from '../lib/captureConflicts'
import { saveSuppliedProfile } from '../data/profileSave'

export const CAPTURE_QUEUED = 'capture-queued'
export const CAPTURE_UPDATE = 'capture-update'

/** A paste that gave nothing to save. Not retried, and nothing already saved is touched. */
export class UnreadableCapture extends Error {}

export async function processCapture(db: any, row: any) {
  const contactRes = await db.from('contacts').select('*').eq('id', row.contact_id).single()
  if (contactRes.error || !contactRes.data) throw new Error('Contact not found')
  const c = contactRes.data
  // What is already saved (from other sources) to compare against, read together with the company name.
  const [companyRes, srcs, pos, edu] = await Promise.all([
    c.company_id ? db.from('companies').select('legal_name').eq('id', c.company_id).maybeSingle() : Promise.resolve({ data: null }),
    db.from('contact_sources').select('id,url,status').eq('contact_id', c.id),
    db.from('contact_positions').select('title,company_name,start_date,end_date,source_ids').eq('contact_id', c.id),
    db.from('contact_education').select('institution,degree,start_date,end_date,source_ids').eq('contact_id', c.id),
  ])
  const company = companyRes.data?.legal_name || ''
  const name = c.display_name || ''
  const text = String(row.raw_text || '')
  const profile = row.part === 'ABOUT' ? profileFromBio(text, name, company) : row.part === 'ACTIVITY' ? activityFromClipboard(text, name) : profileFromClipboard(text, name)
  // Never let an unreadable copy replace what is saved (a whole profile supersedes earlier pastes).
  const nothingCore = !profile.positions.length && !profile.education.length && !profile.about
  const empty = row.part === 'PROFILE' ? nothingCore : row.part === 'SECTIONS' ? nothingCore && !profile.claims.length && !(profile.skills || []).length : !profile.claims.length
  if (empty) throw new UnreadableCapture(row.part === 'ACTIVITY'
    ? `No comments, reposts or posts by ${name} were found in that copy, so nothing was saved.`
    : row.part === 'ABOUT' ? `Nothing about ${name} could be read from that text, so nothing was saved.`
    : `No roles, education or About could be read from that copy of ${name}'s page, so nothing was changed. Scroll to the bottom of their profile, then ⌘A, ⌘C and paste again.`)
  const url = row.source_url || c.profile_url || `manual://${c.id}/profile`
  const urlOf = new Map<string, string>((srcs.data || []).map((s: any) => [s.id, s.url]))
  const from = (ids: any[]) => (ids || []).map(i => urlOf.get(i)).find(Boolean) || ''
  const other = (r: any) => { const u = from(r.source_ids); return !u || u !== url }
  const conflicts = findConflicts(
    { title: c.title, company, positions: (pos.data || []).filter(other).map((r: any) => ({ ...r, source: sourceName(from(r.source_ids)) })), education: (edu.data || []).filter(other).map((r: any) => ({ ...r, source: sourceName(from(r.source_ids)) })) },
    { currentTitle: profile.currentTitle, currentCompany: profile.currentCompany, positions: profile.positions, education: profile.education },
    sourceName(url),
  )
  // An activity page is mostly other people's posts: only their own notes are kept as its text.
  const raw = row.part === 'ABOUT' ? (bioText(text) || text.trim()) : row.part === 'ACTIVITY' ? profile.claims.join('\n') : cleanLinkedInCopy(text, name)
  const profileUrl = c.profile_url || row.part === 'ACTIVITY' ? undefined : linkedinUrlIn(text, name) || undefined
  await saveSuppliedProfile(db, { id: c.id, name, title: c.title, function: c.department, profile_url: c.profile_url, display_name: c.display_name, department: c.department },
    { name, raw, url, profileUrl, kind: 'PROFESSIONAL_PROFILE', profile, research: false, partial: row.part !== 'PROFILE', factsOnly: row.part === 'ACTIVITY' })
  return { roles: profile.positions.length, education: profile.education.length, has_about: Boolean(profile.about), conflicts }
}

export function CaptureQueue({ db, enabled, onSaved, onContactSaved }: { db: any; enabled: boolean; onSaved: (contactIds: string[]) => void; onContactSaved?: (contactId: string) => void }) {
  const [waiting, setWaiting] = useState(0)
  const [failed, setFailed] = useState(0)
  const saved = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!db || !enabled) return
    let stop = false, timer: any = null, active = 0
    // Pastes for one person are saved one after another; different people at the same time.
    const busy = new Map<string, Promise<void>>()
    const emit = (row: any) => window.dispatchEvent(new CustomEvent(CAPTURE_UPDATE, { detail: row }))
    const count = async () => {
      const since = new Date(Date.now() - 86400000).toISOString()
      const [q, f] = await Promise.all([
        db.from('clipboard_captures').select('id', { count: 'exact', head: true }).in('status', ['QUEUED', 'PROCESSING']).gte('created_at', since),
        db.from('clipboard_captures').select('id', { count: 'exact', head: true }).eq('status', 'FAILED').gte('updated_at', new Date(Date.now() - 3600000).toISOString()),
      ])
      if (!stop) { setWaiting(q.count || 0); setFailed(f.count || 0) }
      return q.count || 0
    }
    const save = async (row: any) => {
      emit({ ...row, status: 'PROCESSING' })
      try {
        const result = await processCapture(db, row)
        const done = { status: 'COMPLETED', ...result, error: null, raw_text: null, updated_at: new Date().toISOString() }
        await db.from('clipboard_captures').update(done).eq('id', row.id)
        emit({ ...row, ...done }); saved.current.add(row.contact_id)
        onContactSaved?.(row.contact_id)
      } catch (e) {
        const message = (e instanceof Error ? e.message : 'Could not save the copied profile.').slice(0, 500)
        // Try again later (up to 3 times); after that the copied text is dropped.
        const patch = row.attempts >= 3 || e instanceof UnreadableCapture ? { status: 'FAILED', error: message, raw_text: null } : { status: 'QUEUED', error: message }
        await db.from('clipboard_captures').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', row.id)
        emit({ ...row, ...patch })
      }
    }
    // Up to 3 workers in this tab, each claiming the next waiting paste until none are left (a claim that finds one starts another).
    const worker = async () => {
      active++
      try {
        while (!stop) {
          const { data: row, error } = await db.rpc('claim_clipboard_capture')
          if (error || !row?.id) break
          if (active < 3) void worker()   // more may be waiting: save them side by side
          void count()
          const before = busy.get(row.contact_id) || Promise.resolve()
          const mine = before.then(() => save(row))
          busy.set(row.contact_id, mine)
          await mine
          if (busy.get(row.contact_id) === mine) busy.delete(row.contact_id)
        }
      } finally { active-- }
      if (active === 0 && !stop) {
        const left = await count()
        // Refresh the whole dashboard once the queue is empty (scores, lists); the contact page updates sooner.
        if (!left && saved.current.size) { const ids = [...saved.current]; saved.current.clear(); onSaved(ids) }
        clearTimeout(timer); timer = setTimeout(run, 15000)
      }
    }
    const run = () => { if (!stop && active === 0) void worker() }
    const kick = () => { setWaiting(w => w + 1); if (!stop && active < 3) void worker() }
    window.addEventListener(CAPTURE_QUEUED, kick)
    run()
    return () => { stop = true; clearTimeout(timer); window.removeEventListener(CAPTURE_QUEUED, kick) }
  }, [db, enabled])
  if (!enabled || (!waiting && !failed)) return null
  return <span className={`capture-dot ${waiting ? 'yellow' : 'red'}`} role="status" title="Pasted profiles are saved in the background; you can keep working.">
    <i />{waiting ? `Saving ${waiting} pasted profile${waiting > 1 ? 's' : ''}…` : `${failed} paste${failed > 1 ? 's' : ''} failed`}
  </span>
}
