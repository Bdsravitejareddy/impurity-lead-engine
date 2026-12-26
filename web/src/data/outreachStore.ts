import { supabase } from './supabase'
import { PIPELINE_STAGES, pipelineKey, savePipelineStage } from './pipelineStore'

// One row of public.contact_touches: a single interaction with a person.
export type Touch = {
  id: string
  contact_id: string
  pipeline_key: string | null
  channel: string
  direction: 'OUTBOUND' | 'INBOUND'
  outcome: string
  notes?: string | null
  next_step?: string | null
  next_step_due?: string | null
  occurred_at: string
  logged_by?: string | null
}

export const CHANNELS = ['EMAIL', 'CALL', 'LINKEDIN', 'MEETING', 'WHATSAPP', 'OTHER'] as const
export const OUTCOMES = ['SENT', 'NO_REPLY', 'REPLIED', 'MEETING_BOOKED', 'NOT_INTERESTED', 'BOUNCED', 'WRONG_PERSON', 'OTHER'] as const

export const OUTCOME_LABELS: Record<string, string> = {
  SENT: 'Sent', NO_REPLY: 'No reply', REPLIED: 'Replied', MEETING_BOOKED: 'Meeting booked',
  NOT_INTERESTED: 'Not interested', BOUNCED: 'Bounced', WRONG_PERSON: 'Wrong person', OTHER: 'Other',
}

const RESPONSE_OUTCOMES = new Set(['REPLIED', 'MEETING_BOOKED', 'NOT_INTERESTED'])

export type OutreachSummary = {
  touches: number
  outbound: number
  responses: number
  lastTouchAt: string | null
  lastChannel: string | null
  lastOutcome: string | null
  lastDirection: string | null
  nextStep: string | null
  nextStepDue: string | null
}

const EMPTY_SUMMARY: OutreachSummary = { touches: 0, outbound: 0, responses: 0, lastTouchAt: null, lastChannel: null, lastOutcome: null, lastDirection: null, nextStep: null, nextStepDue: null }

const time = (value: string | null | undefined) => {
  const parsed = value ? Date.parse(value) : NaN
  return Number.isNaN(parsed) ? 0 : parsed
}

/** Newest first. */
export function sortTouches(touches: Touch[]): Touch[] {
  return [...touches].sort((a, b) => time(b.occurred_at) - time(a.occurred_at))
}

/** Counts and the latest state of a contact's outreach journey. */
export function summarizeTouches(touches: Touch[]): OutreachSummary {
  if (!touches.length) return EMPTY_SUMMARY
  const ordered = sortTouches(touches)
  const latest = ordered[0]
  // The open next step is the earliest due one among touches that set one.
  const pending = ordered.filter(touch => touch.next_step).sort((a, b) => (time(a.next_step_due) || Infinity) - (time(b.next_step_due) || Infinity))[0]
  return {
    touches: touches.length,
    outbound: touches.filter(touch => touch.direction === 'OUTBOUND').length,
    responses: touches.filter(touch => touch.direction === 'INBOUND' || RESPONSE_OUTCOMES.has(touch.outcome)).length,
    lastTouchAt: latest.occurred_at,
    lastChannel: latest.channel,
    lastOutcome: latest.outcome,
    lastDirection: latest.direction,
    nextStep: pending?.next_step || null,
    nextStepDue: pending?.next_step_due || null,
  }
}

/** Touches grouped and summarized by contact id. */
export function summarizeByContact(touches: Touch[]): Map<string, OutreachSummary> {
  const grouped = new Map<string, Touch[]>()
  touches.forEach(touch => grouped.set(touch.contact_id, [...(grouped.get(touch.contact_id) || []), touch]))
  return new Map(Array.from(grouped, ([contactId, items]) => [contactId, summarizeTouches(items)]))
}

/** The lead stage a touch shows was reached: contacting, a reply, or a meeting. */
export function impliedStage(touch: Pick<Touch, 'direction' | 'outcome'>): string | null {
  if (touch.outcome === 'MEETING_BOOKED') return 'MEETING'
  if (touch.direction === 'INBOUND' || touch.outcome === 'REPLIED') return 'REPLIED'
  if (touch.direction === 'OUTBOUND' && !['BOUNCED', 'WRONG_PERSON'].includes(touch.outcome)) return 'CONTACTED'
  return null
}

/** Move the lead forward to the touch's stage; never move it back or reopen WON/LOST. */
export function advancedStage(current: string | undefined, touch: Pick<Touch, 'direction' | 'outcome'>): string | null {
  const target = impliedStage(touch)
  if (!target) return null
  if (current === 'WON' || current === 'LOST') return null
  const order = PIPELINE_STAGES as readonly string[]
  return order.indexOf(target) > order.indexOf(current || 'NEW') ? target : null
}

export async function loadTouches(contactId: string): Promise<Touch[]> {
  if (!supabase || !contactId) return []
  const { data, error } = await supabase.from('contact_touches').select('*').eq('contact_id', contactId).order('occurred_at', { ascending: false })
  if (error) throw new Error(error.message)
  return (data ?? []) as Touch[]
}

export type NewTouch = Omit<Touch, 'id' | 'logged_by' | 'pipeline_key'> & { lead?: { company: string; molecule: string } | null }

/** Save a touch and, when it was about a lead, move that lead's pipeline stage forward. */
export async function logTouch(touch: NewTouch): Promise<{ touch: Touch; stage: string | null }> {
  if (!supabase) throw new Error('Logging outreach requires live Supabase')
  const key = touch.lead ? pipelineKey(touch.lead.company, touch.lead.molecule) : null
  const { lead, ...row } = touch
  const { data, error } = await supabase.from('contact_touches').insert({ ...row, pipeline_key: key }).select('*').single()
  if (error) throw new Error(error.message)
  let stage: string | null = null
  if (lead && key) {
    const { data: current } = await supabase.from('opportunity_pipeline').select('stage').eq('pipeline_key', key).maybeSingle()
    stage = advancedStage(current?.stage, touch)
    if (stage) await savePipelineStage(lead.company, lead.molecule, stage)
  }
  return { touch: data as Touch, stage }
}

export async function deleteTouch(id: string): Promise<void> {
  if (!supabase) throw new Error('Deleting outreach requires live Supabase')
  const { error } = await supabase.from('contact_touches').delete().eq('id', id)
  if (error) throw new Error(error.message)
}
