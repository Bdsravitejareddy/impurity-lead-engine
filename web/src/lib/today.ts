// The "Today" home page: what to do now, in one place.
//  - Pursue now: leads Claude marked PURSUE, with a ready-to-send email.
//  - Follow-ups due: people whose logged next step is due (from the outreach log).
//  - New this week: leads that first qualified, or got new evidence, in the last 7 days.
// When Claude has not analysed anything yet, "Start here" falls back to the best
// HOT/HIGH leads nobody has contacted.
import type { LeadAnalysis } from './leadAnalysis'

const DAY = 86_400_000
const time = (value: any) => { const t = value ? new Date(value).getTime() : NaN; return Number.isNaN(t) ? 0 : t }

export type TodayContact = { id?: string; name: string; title?: string; email?: string; email_status?: string; outreach?: any }
export type PursueItem = { lead: any; analysis: LeadAnalysis | null; contact: TodayContact | null; email: { subject: string; body: string } }
export type FollowUp = { lead: any; contact: TodayContact; due: string; step: string; overdue: boolean }
export type NewItem = { lead: any; date: string; reason: 'new_lead' | 'new_evidence' }

const peopleOf = (lead: any): TodayContact[] => [...(lead?.contacts || []), ...(lead?.other_company_contacts || [])]
const contacted = (lead: any) => peopleOf(lead).some(person => (person.outreach?.touches || 0) > 0)

/** The best person to email: a linked contact with an email first, then anyone with an email. */
export function bestContact(lead: any): TodayContact | null {
  const people = peopleOf(lead)
  return people.find(p => p.email) || people[0] || null
}

const firstName = (name?: string) => (name || '').replace(/^(dr|mr|ms|mrs|prof)\.?\s+/i, '').split(/\s+/)[0] || ''

export function draftEmail(lead: any, analysis: LeadAnalysis | null, contact: TodayContact | null): { subject: string; body: string } {
  const molecule = lead?.opportunity?.molecule || 'your programme'
  const hello = contact?.name ? `Hi ${firstName(contact.name)},` : 'Hello,'
  const opening = analysis?.opening_line || lead?.outreach?.personalization_hook || `I noticed recent activity at ${lead?.account?.company || 'your company'} on ${molecule}.`
  const offer = analysis?.what_to_offer || lead?.outreach?.value_hypothesis || `impurity reference standards for ${molecule}`
  const body = [hello, '', opening, '', `We supply ${offer.replace(/^\w/, c => c.toLowerCase()).replace(/\.$/, '')}, with full characterisation data, so your team can move faster on method work and filings.`, '', 'Would a short call next week be useful, or should I send a list of what we have for ' + molecule + '?', '', 'Best regards,']
  return { subject: `${molecule} impurity standards`, body: body.join('\n') }
}

export function buildToday(leads: any[], analyses: LeadAnalysis[], now = Date.now()) {
  const byOpportunity = new Map(analyses.map(a => [a.opportunity_id, a]))
  const ranked = analyses.length
    ? leads.filter(l => byOpportunity.get(l.id)?.verdict === 'PURSUE')
        .sort((a, b) => Number(byOpportunity.get(b.id)?.confidence || 0) - Number(byOpportunity.get(a.id)?.confidence || 0) || Number(b.opportunity?.score || 0) - Number(a.opportunity?.score || 0))
    : leads.filter(l => ['HOT', 'HIGH'].includes(l.opportunity?.priority) && !contacted(l))
        .sort((a, b) => Number(b.opportunity?.score || 0) - Number(a.opportunity?.score || 0))
  const pursue: PursueItem[] = ranked.slice(0, 10).map(lead => {
    const analysis = byOpportunity.get(lead.id) || null
    const contact = bestContact(lead)
    return { lead, analysis, contact, email: draftEmail(lead, analysis, contact) }
  })

  const seen = new Set<string>()
  const followUps: FollowUp[] = []
  for (const lead of leads) {
    for (const contact of peopleOf(lead)) {
      const due = contact.outreach?.nextStepDue
      const key = contact.id || `${lead.account?.company}|${contact.name}`
      if (!due || seen.has(key) || time(due) > now + 3 * DAY) continue
      seen.add(key)
      followUps.push({ lead, contact, due, step: contact.outreach?.nextStep || 'Follow up', overdue: time(due) < now - DAY })
    }
  }
  followUps.sort((a, b) => time(a.due) - time(b.due))

  const fresh: NewItem[] = []
  for (const lead of leads) {
    const first = lead.opportunity?.first_qualified_at
    const newest = (lead.evidence || []).map((e: any) => e.date).filter(Boolean).sort().at(-1)
    if (first && now - time(first) <= 7 * DAY) fresh.push({ lead, date: first, reason: 'new_lead' })
    else if (newest && now - time(newest) <= 7 * DAY && time(newest) <= now) fresh.push({ lead, date: newest, reason: 'new_evidence' })
  }
  fresh.sort((a, b) => time(b.date) - time(a.date))

  return { pursue, followUps, fresh: fresh.slice(0, 12), analysed: analyses.length > 0 }
}
