import { describe, expect, it } from 'vitest'
import { advancedStage, impliedStage, summarizeByContact, summarizeTouches, type Touch } from './outreachStore'

const touch = (over: Partial<Touch>): Touch => ({ id: Math.random().toString(36), contact_id: 'c1', pipeline_key: null, channel: 'EMAIL', direction: 'OUTBOUND', outcome: 'SENT', occurred_at: '2026-12-01T09:00:00Z', ...over })

describe('outreach summary', () => {
  it('counts touches and responses and reports the latest one', () => {
    const summary = summarizeTouches([
      touch({ occurred_at: '2026-11-20T09:00:00Z', outcome: 'NO_REPLY' }),
      touch({ occurred_at: '2026-12-03T09:00:00Z', channel: 'CALL', outcome: 'REPLIED' }),
      touch({ occurred_at: '2026-11-25T09:00:00Z', direction: 'INBOUND', outcome: 'OTHER' }),
    ])
    expect(summary).toMatchObject({ touches: 3, outbound: 2, responses: 2, lastChannel: 'CALL', lastOutcome: 'REPLIED', lastTouchAt: '2026-12-03T09:00:00Z' })
  })

  it('surfaces the earliest due next step', () => {
    const summary = summarizeTouches([
      touch({ next_step: 'Send COA samples', next_step_due: '2026-12-15' }),
      touch({ next_step: 'Follow-up call', next_step_due: '2026-12-10' }),
    ])
    expect(summary).toMatchObject({ nextStep: 'Follow-up call', nextStepDue: '2026-12-10' })
  })

  it('is empty for a contact never reached', () => {
    expect(summarizeTouches([])).toMatchObject({ touches: 0, lastTouchAt: null })
  })

  it('groups touches by contact', () => {
    const byContact = summarizeByContact([touch({ contact_id: 'a' }), touch({ contact_id: 'a' }), touch({ contact_id: 'b' })])
    expect(byContact.get('a')?.touches).toBe(2)
    expect(byContact.get('b')?.touches).toBe(1)
  })
})

describe('lead stage from a touch', () => {
  it('maps outreach to the pipeline stage it proves', () => {
    expect(impliedStage({ direction: 'OUTBOUND', outcome: 'SENT' })).toBe('CONTACTED')
    expect(impliedStage({ direction: 'OUTBOUND', outcome: 'REPLIED' })).toBe('REPLIED')
    expect(impliedStage({ direction: 'INBOUND', outcome: 'OTHER' })).toBe('REPLIED')
    expect(impliedStage({ direction: 'OUTBOUND', outcome: 'MEETING_BOOKED' })).toBe('MEETING')
    expect(impliedStage({ direction: 'OUTBOUND', outcome: 'BOUNCED' })).toBeNull()
  })

  it('only moves a lead forward and never reopens a closed one', () => {
    expect(advancedStage(undefined, { direction: 'OUTBOUND', outcome: 'SENT' })).toBe('CONTACTED')
    expect(advancedStage('MEETING', { direction: 'OUTBOUND', outcome: 'REPLIED' })).toBeNull()
    expect(advancedStage('CONTACTED', { direction: 'OUTBOUND', outcome: 'MEETING_BOOKED' })).toBe('MEETING')
    expect(advancedStage('WON', { direction: 'INBOUND', outcome: 'REPLIED' })).toBeNull()
    expect(advancedStage('LOST', { direction: 'OUTBOUND', outcome: 'SENT' })).toBeNull()
  })
})
