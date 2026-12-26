// Claude's daily analysis of a lead (table lead_analyses), written by the
// cloud scheduled task after each crawl. Optional: a missing table or row
// just means no panel.
import { supabase } from '../data/supabase'

export type LeadAnalysis = {
  opportunity_id: string
  verdict: 'PURSUE' | 'WATCH' | 'NOISE'
  why_now: string
  what_to_offer: string | null
  who_to_contact: string | null
  opening_line: string | null
  risks: string | null
  confidence: number | null
  evidence_urls: string[]
  model: string | null
  analysed_at: string
}

export const VERDICT_TEXT: Record<LeadAnalysis['verdict'], string> = {
  PURSUE: 'Pursue now',
  WATCH: 'Watch',
  NOISE: 'Likely noise',
}

export async function fetchLeadAnalysis(opportunityId: string): Promise<LeadAnalysis | null> {
  if (!supabase || !opportunityId) return null
  const { data, error } = await supabase.from('lead_analyses').select('*').eq('opportunity_id', opportunityId).maybeSingle()
  return error ? null : (data as LeadAnalysis | null)
}

export async function fetchLeadAnalyses(): Promise<LeadAnalysis[]> {
  if (!supabase) return []
  const { data, error } = await supabase.from('lead_analyses').select('*').order('analysed_at', { ascending: false }).limit(1000)
  return error ? [] : ((data || []) as LeadAnalysis[])
}
