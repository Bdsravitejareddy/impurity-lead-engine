// Today's work as bubbles. Each bubble is one thing to act on, coloured by
// what kind of action it is; bigger bubbles matter more.
//   reply     blue    they wrote back and we haven't answered
//   followup  amber   a logged next step is due (red edge when overdue)
//   meeting   green   a meeting is booked
//   contacted orange  we reached out, waiting on them
//   pursue    pink    best leads nobody has contacted yet (Claude PURSUE first)
//   fresh     purple  new leads or new evidence this week
import { bestContact, type FollowUp, type NewItem, type PursueItem, type TodayContact } from './today'

export type BubbleKind = 'reply' | 'followup' | 'meeting' | 'contacted' | 'pursue' | 'fresh'
export type Bubble = {
  key: string
  kind: BubbleKind
  title: string
  detail: string
  weight: number // 0..1, drives size
  overdue?: boolean
  molecules?: string[]
  lead: any
  contact: TodayContact | null
}

export const KINDS: { kind: BubbleKind; label: string; color: string; action: string }[] = [
  { kind: 'reply', label: 'Replies to answer', color: '#3F7FE8', action: 'Answer' },
  { kind: 'followup', label: 'Follow-ups due', color: '#E9A23B', action: 'Follow up' },
  { kind: 'meeting', label: 'Meetings booked', color: '#2FA37A', action: 'Prepare' },
  { kind: 'contacted', label: 'Waiting on them', color: '#F07F4F', action: 'Nudge later' },
  { kind: 'pursue', label: 'Pursue now', color: '#D45BC8', action: 'Email' },
  { kind: 'fresh', label: 'New this week', color: '#6B4FE0', action: 'Review' },
]
export const kindInfo = (kind: BubbleKind) => KINDS.find(k => k.kind === kind)!

const people = (lead: any): TodayContact[] => [...(lead?.contacts || []), ...(lead?.other_company_contacts || [])]
const DAY = 86_400_000
const ago = (iso: string | null | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(t)) return ''
  const d = Math.round((now - t) / DAY)
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`
}
const leadKey = (lead: any) => String(lead?.id || `${lead?.account?.company}|${lead?.opportunity?.molecule}`)
const score = (lead: any) => Math.max(0, Math.min(1, Number(lead?.opportunity?.score || 0) / 100))

export function buildBubbles(t: { pursue: PursueItem[]; followUps: FollowUp[]; fresh: NewItem[] }, leads: any[], now = Date.now()): Bubble[] {
  const out: Bubble[] = []
  const seenContact = new Set<string>()
  const contactKey = (lead: any, c: TodayContact) => c.id || `${lead?.account?.company}|${c.name}`

  // Outreach state per person: replies, meetings, waiting.
  for (const lead of leads) {
    for (const c of people(lead)) {
      const o = c.outreach
      if (!o || !o.touches) continue
      const key = contactKey(lead, c)
      if (seenContact.has(key)) continue
      const theyWrote = o.lastDirection === 'INBOUND' || o.lastOutcome === 'REPLIED'
      const meeting = o.lastOutcome === 'MEETING_BOOKED'
      const waiting = o.lastDirection === 'OUTBOUND' && ['SENT', 'NO_REPLY', null, undefined].includes(o.lastOutcome)
      const kind: BubbleKind | null = theyWrote ? 'reply' : meeting ? 'meeting' : waiting ? 'contacted' : null
      if (!kind) continue
      seenContact.add(key)
      const when = ago(o.lastTouchAt, now)
      out.push({
        key: `${kind}:${key}`, kind, lead, contact: c,
        title: c.name,
        detail: kind === 'reply' ? `${lead.account.company} replied${when ? ' ' + when : ''}` : kind === 'meeting' ? `Meeting booked with ${lead.account.company}` : `Contacted ${when || 'recently'} · ${lead.account.company}`,
        weight: kind === 'reply' ? 1 : kind === 'meeting' ? 0.85 : 0.45,
      })
    }
  }
  for (const f of t.followUps) {
    const key = contactKey(f.lead, f.contact)
    if (seenContact.has(key)) continue
    seenContact.add(key)
    out.push({ key: `followup:${key}`, kind: 'followup', lead: f.lead, contact: f.contact, title: f.contact.name, detail: `${f.step} · ${f.overdue ? 'overdue' : 'due ' + (ago(f.due, now) === 'today' ? 'today' : f.due.slice(0, 10))}`, weight: f.overdue ? 0.95 : 0.75, overdue: f.overdue })
  }
  // One bubble per company: a second molecule at the same company joins the first.
  const leadSeen = new Set<string>()
  const byCompany = new Map<string, Bubble>()
  const addLead = (kind: BubbleKind, lead: any, contact: TodayContact | null, note: string, weight: number) => {
    if (leadSeen.has(leadKey(lead))) return
    leadSeen.add(leadKey(lead))
    const company = String(lead.account?.company || '')
    const ck = `${kind}:${company.toLowerCase().replace(/[^a-z0-9]+/g, '')}`
    const existing = byCompany.get(ck)
    if (existing) {
      existing.molecules!.push(lead.opportunity.molecule)
      existing.detail = `${existing.molecules!.slice(0, 3).join(', ')}${existing.molecules!.length > 3 ? ` +${existing.molecules!.length - 3}` : ''} · ${existing.molecules!.length} molecules`
      existing.weight = Math.min(1, Math.max(existing.weight, weight) + 0.06)
      return
    }
    const bubble: Bubble = { key: ck, kind, lead, contact, title: company, detail: `${lead.opportunity.molecule} · ${note}`, weight, molecules: [lead.opportunity.molecule] }
    byCompany.set(ck, bubble)
    out.push(bubble)
  }
  for (const p of t.pursue) addLead('pursue', p.lead, p.contact, `score ${p.lead.opportunity.score}${p.contact ? ' · ' + p.contact.name : ''}`, 0.45 + 0.5 * score(p.lead))
  for (const n of t.fresh) addLead('fresh', n.lead, bestContact(n.lead), `${n.reason === 'new_lead' ? 'new lead' : 'new evidence'} ${ago(n.date, now)}`, 0.3 + 0.4 * score(n.lead))
  return out
}

export type Body = { x: number; y: number; vx: number; vy: number; r: number; hx: number; hy: number }

/** Where each kind gathers: spread across the width in KINDS order, only kinds that are present. */
export function homes(kinds: BubbleKind[], width: number, height: number): Map<BubbleKind, { x: number; y: number }> {
  const present = KINDS.map(k => k.kind).filter(k => kinds.includes(k))
  const map = new Map<BubbleKind, { x: number; y: number }>()
  present.forEach((k, i) => map.set(k, { x: width * (i + 0.5) / present.length, y: height * (i % 2 ? 0.56 : 0.46) }))
  return map
}

export const radiusFor = (weight: number, width: number, count: number) => {
  const base = Math.max(20, Math.min(54, width / Math.max(11, Math.sqrt(count) * 5.2)))
  return Math.round(base * (0.62 + 0.6 * weight))
}

/** One step: pull toward home, push apart overlapping bubbles, keep inside the box, optional pointer push. */
export function step(bodies: Body[], width: number, height: number, pointer: { x: number; y: number } | null = null, t = 0) {
  for (const [i, b] of bodies.entries()) {
    b.vx += (b.hx - b.x) * 0.0016 + Math.sin(t / 1400 + i) * 0.012
    b.vy += (b.hy - b.y) * 0.0024 + Math.cos(t / 1700 + i * 1.3) * 0.012
    if (pointer) {
      const dx = b.x - pointer.x, dy = b.y - pointer.y, d = Math.hypot(dx, dy) || 1
      const reach = b.r + 70
      if (d < reach) { const f = (reach - d) / reach * 0.9; b.vx += dx / d * f; b.vy += dy / d * f }
    }
  }
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
    const a = bodies[i], b = bodies[j]
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01, min = a.r + b.r + 6
    if (d < min) { const push = (min - d) / d * 0.5; a.x -= dx * push * 0.5; a.y -= dy * push * 0.5; b.x += dx * push * 0.5; b.y += dy * push * 0.5 }
  }
  for (const b of bodies) {
    b.vx *= 0.86; b.vy *= 0.86
    b.x = Math.max(b.r, Math.min(width - b.r, b.x + b.vx))
    b.y = Math.max(b.r, Math.min(height - b.r, b.y + b.vy))
  }
}

/** Small and simple: bubbles are dots around the overview, not the main content. */
export const dotRadius = (weight: number) => Math.round(7 + 11 * Math.max(0, Math.min(1, weight)))

export type Drifter = { x: number; y: number; vx: number; vy: number; r: number }

/** Free floating: each dot wanders on its own, bounces off the edges, parts for the cursor and its neighbours. */
export function drift(dots: Drifter[], width: number, height: number, pointer: { x: number; y: number } | null = null, t = 0) {
  for (const [i, d] of dots.entries()) {
    d.vx += Math.sin(t / 2100 + i * 1.7) * 0.006
    d.vy += Math.cos(t / 2500 + i * 2.3) * 0.006
    if (pointer) {
      const dx = d.x - pointer.x, dy = d.y - pointer.y, dist = Math.hypot(dx, dy) || 1, reach = d.r + 60
      if (dist < reach) { const f = (reach - dist) / reach * 0.35; d.vx += dx / dist * f; d.vy += dy / dist * f }
    }
  }
  for (let i = 0; i < dots.length; i++) for (let j = i + 1; j < dots.length; j++) {
    const a = dots[i], b = dots[j]
    const dx = b.x - a.x, dy = b.y - a.y, dist = Math.hypot(dx, dy) || 0.01, min = a.r + b.r + 4
    if (dist < min) { const push = (min - dist) / dist * 0.25; a.vx -= dx * push * 0.1; a.vy -= dy * push * 0.1; b.vx += dx * push * 0.1; b.vy += dy * push * 0.1 }
  }
  for (const d of dots) {
    const speed = Math.hypot(d.vx, d.vy), max = 0.9, min = 0.12
    if (speed > max) { d.vx *= max / speed; d.vy *= max / speed }
    else if (speed < min) { const a = Math.atan2(d.vy, d.vx) || 0.7; d.vx = Math.cos(a) * min; d.vy = Math.sin(a) * min }
    d.vx *= 0.985; d.vy *= 0.985
    d.x += d.vx; d.y += d.vy
    if (d.x < d.r) { d.x = d.r; d.vx = Math.abs(d.vx) } else if (d.x > width - d.r) { d.x = width - d.r; d.vx = -Math.abs(d.vx) }
    if (d.y < d.r) { d.y = d.r; d.vy = Math.abs(d.vy) } else if (d.y > height - d.r) { d.y = height - d.r; d.vy = -Math.abs(d.vy) }
  }
}
