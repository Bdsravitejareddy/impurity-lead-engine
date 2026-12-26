import { describe, expect, it } from 'vitest'
import { buildBubbles, homes, radiusFor, step } from '../lib/bubbles'
import { personBrief, shortHeadline } from '../lib/personBrief'

const NOW = new Date('2026-12-26T12:00:00Z').getTime()
const lead = (company: string, contacts: any[] = [], score = 80) => ({ id: company, account: { company }, opportunity: { molecule: 'Sitagliptin', score }, contacts })

describe('today bubbles', () => {
  it('turns outreach state into reply / meeting / waiting bubbles, one per person', () => {
    const leads = [
      lead('A', [{ id: 'p1', name: 'Ann', outreach: { touches: 2, lastDirection: 'INBOUND', lastOutcome: 'REPLIED', lastTouchAt: '2026-12-25T10:00:00Z' } }]),
      lead('B', [{ id: 'p2', name: 'Ben', outreach: { touches: 1, lastDirection: 'OUTBOUND', lastOutcome: 'SENT', lastTouchAt: '2026-12-20T10:00:00Z' } }]),
      lead('C', [{ id: 'p3', name: 'Cat', outreach: { touches: 3, lastDirection: 'OUTBOUND', lastOutcome: 'MEETING_BOOKED' } }]),
      lead('D', [{ id: 'p1', name: 'Ann', outreach: { touches: 2, lastDirection: 'INBOUND', lastOutcome: 'REPLIED' } }]),
    ]
    const out = buildBubbles({ pursue: [], followUps: [], fresh: [] }, leads, NOW)
    expect(out.map(b => [b.kind, b.title])).toEqual([['reply', 'Ann'], ['contacted', 'Ben'], ['meeting', 'Cat']])
    expect(out[0].detail).toBe('A replied yesterday')
    expect(out[1].detail).toBe('Contacted 6 days ago · B')
  })

  it('adds follow-ups, pursue and new leads without repeating a lead', () => {
    const l1 = lead('E', [], 100), l2 = lead('F', [], 40)
    const out = buildBubbles({
      followUps: [{ lead: l2, contact: { id: 'q', name: 'Quinn' }, due: '2026-12-20', step: 'Call', overdue: true }],
      pursue: [{ lead: l1, analysis: null, contact: null, email: { subject: '', body: '' } }],
      fresh: [{ lead: l1, date: '2026-12-24', reason: 'new_lead' }, { lead: l2, date: '2026-12-24', reason: 'new_evidence' }],
    }, [], NOW)
    expect(out.map(b => b.kind)).toEqual(['followup', 'pursue', 'fresh'])
    expect(out[0]).toMatchObject({ overdue: true, detail: 'Call · overdue' })
    expect(out[1].weight).toBeGreaterThan(out[2].weight)
  })

  it('settles bubbles inside the box without overlap', () => {
    const w = 800, h = 400
    const home = homes(['reply', 'pursue', 'fresh'], w, h)
    expect(home.size).toBe(3)
    const bodies = Array.from({ length: 18 }, (_, i) => { const k = (['reply', 'pursue', 'fresh'] as const)[i % 3]; const p = home.get(k)!; return { x: p.x + i, y: p.y, vx: 0, vy: 0, r: radiusFor(0.5, w, 18), hx: p.x, hy: p.y } })
    for (let i = 0; i < 400; i++) step(bodies, w, h)
    for (const b of bodies) { expect(b.x).toBeGreaterThanOrEqual(b.r); expect(b.x).toBeLessThanOrEqual(w - b.r); expect(b.y).toBeLessThanOrEqual(h - b.r) }
    let worst = 0
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) worst = Math.max(worst, bodies[i].r + bodies[j].r - Math.hypot(bodies[i].x - bodies[j].x, bodies[i].y - bodies[j].y))
    expect(worst).toBeLessThan(6)
  })
})

describe('person brief', () => {
  it('shortens the OpenAlex summary and picks the works that matter for the molecule', () => {
    expect(shortHeadline('Professional summary: 56 publications indexed by OpenAlex (2022–2026), affiliated with Novartis. Main research topics: Carcinogens and Genotoxicity Assessment, Computational Drug Discovery Methods, Animal testing.'))
      .toBe('56 papers (2022–2026) · Carcinogens and Genotoxicity Assessment, Computational Drug Discovery Methods')
    const b = personBrief({ id: 'x', display_name: 'Kim Lee', intelligence: {
      claims: [{ provenance: 'OBSERVED', claim_text: 'Professional summary: 3 publications indexed by OpenAlex (2024–2026). Main research topics: Analytical Methods.' }],
      works: [
        { attribution: 'PERSON_DIRECT', title: 'Federated learning in drug discovery', work_date: '2026-01-01' },
        { attribution: 'PERSON_DIRECT', title: 'N-nitroso impurities of alpelisib', work_date: '2023-01-01' },
        { attribution: 'PERSON_DIRECT', title: 'Forced degradation of ribociclib', work_date: '2025-01-01' },
        { attribution: 'PERSON_DIRECT', title: 'Protein purification', work_date: '2020-01-01' },
      ],
      themes: [{ theme: 'Nitrosamines' }], jtbd: [{ statement: 'Set impurity limits' }],
    } }, 'Alpelisib')
    expect(b.headline).toBe('3 papers (2024–2026) · Analytical Methods')
    expect(b.relevant).toEqual(['N-nitroso impurities of alpelisib', 'Forced degradation of ribociclib'])
    expect(b.workCount).toBe(4)
    expect(b.observed).toHaveLength(5)
    expect(b.inferred).toEqual(['Topic: Nitrosamines', 'Likely job: Set impurity limits'])
  })
})

describe('company grouping', () => {
  it('folds two molecules at one company into one bubble', () => {
    const a = { id: 'm1', account: { company: 'Merck Sharp Dohme' }, opportunity: { molecule: 'Sitagliptin', score: 90 }, contacts: [] }
    const b = { id: 'm2', account: { company: 'MERCK SHARP DOHME' }, opportunity: { molecule: 'Ertugliflozin', score: 70 }, contacts: [] }
    const out = buildBubbles({ pursue: [], followUps: [], fresh: [{ lead: a, date: '2026-12-24', reason: 'new_lead' }, { lead: b, date: '2026-12-24', reason: 'new_lead' }] }, [], NOW)
    expect(out).toHaveLength(1)
    expect(out[0].detail).toBe('Sitagliptin, Ertugliflozin · 2 molecules')
  })
})
