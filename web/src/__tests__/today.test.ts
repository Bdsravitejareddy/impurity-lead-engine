import { describe, expect, it } from 'vitest'
import { bestContact, buildToday, draftEmail } from '../lib/today'

const NOW = new Date('2026-12-26T12:00:00Z').getTime()
const lead = (id: string, extra: any = {}) => ({
  id, account: { company: `Co ${id}` }, opportunity: { molecule: 'Sitagliptin', priority: 'HOT', score: 80, ...(extra.opportunity || {}) },
  contacts: extra.contacts || [], other_company_contacts: extra.others || [], evidence: extra.evidence || [],
})
const analysis = (id: string, verdict: any, confidence = 0.5) => ({ opportunity_id: id, verdict, why_now: `why ${id}`, what_to_offer: 'Nitrosamine standards for sitagliptin.', who_to_contact: null, opening_line: 'Saw your ANDA approval in November.', risks: null, confidence, evidence_urls: [], model: 'm', analysed_at: '2026-12-26' })

describe('Today', () => {
  it('lists Claude PURSUE leads by confidence with a drafted email', () => {
    const leads = [lead('a', { contacts: [{ name: 'Dr. Asha Rao', email: 'asha@co.com' }] }), lead('b'), lead('c')]
    const today = buildToday(leads, [analysis('a', 'PURSUE', 0.6), analysis('b', 'PURSUE', 0.9), analysis('c', 'NOISE')] as any, NOW)
    expect(today.pursue.map(p => p.lead.id)).toEqual(['b', 'a'])
    const email = today.pursue[1].email
    expect(email.body).toContain('Hi Asha,')
    expect(email.body).toContain('Saw your ANDA approval in November.')
    expect(email.body).toContain('nitrosamine standards for sitagliptin')
  })

  it('falls back to uncontacted HOT/HIGH leads before any analysis exists', () => {
    const touched = lead('t', { contacts: [{ name: 'X', outreach: { touches: 1 } }] })
    const today = buildToday([touched, lead('u', { opportunity: { score: 90 } }), lead('r', { opportunity: { priority: 'REVIEW' } })], [], NOW)
    expect(today.analysed).toBe(false)
    expect(today.pursue.map(p => p.lead.id)).toEqual(['u'])
  })

  it('collects due and overdue follow-ups once per person', () => {
    const person = { id: 'p1', name: 'Asha', outreach: { nextStepDue: '2026-12-20', nextStep: 'Send price list' } }
    const later = { id: 'p2', name: 'Ravi', outreach: { nextStepDue: '2027-01-20', nextStep: 'Call' } }
    const today = buildToday([lead('a', { contacts: [person, later] }), lead('b', { others: [person] })], [], NOW)
    expect(today.followUps).toHaveLength(1)
    expect(today.followUps[0]).toMatchObject({ overdue: true, step: 'Send price list' })
  })

  it('shows new leads and fresh evidence from the last week', () => {
    const leads = [lead('n', { opportunity: { first_qualified_at: '2026-12-24' } }), lead('e', { evidence: [{ date: '2026-12-22' }] }), lead('o', { evidence: [{ date: '2026-10-01' }] })]
    expect(buildToday(leads, [], NOW).fresh.map(f => [f.lead.id, f.reason])).toEqual([['n', 'new_lead'], ['e', 'new_evidence']])
  })

  it('prefers a contact with an email and writes a neutral email without one', () => {
    expect(bestContact(lead('a', { contacts: [{ name: 'No Mail' }], others: [{ name: 'Mail', email: 'm@co.com' }] }))?.name).toBe('Mail')
    expect(draftEmail(lead('a'), null, null).body.startsWith('Hello,')).toBe(true)
  })
})
