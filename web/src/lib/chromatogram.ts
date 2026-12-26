// The Today page's "lead chromatogram": every lead is a peak, like a compound
// on an HPLC trace. Peak height is the lead score; position is how recent the
// newest evidence is (left = 90 days ago, right = today).
import type { LeadAnalysis } from './leadAnalysis'

const DAY = 86_400_000
export const MAX_PEAKS = 30
const EDGE = 0.03 // keep the outermost peaks off the chart edges
const MIN_GAP = 0.022 // leads with the same date are nudged apart so each dot stays clickable

export type Peak = { lead: any; key: string; score: number; days: number; x: number; y: number }
export type ChromFilter = 'all' | 'pursue' | 'fda'

const time = (value: any) => { const t = value ? new Date(value).getTime() : NaN; return Number.isNaN(t) ? NaN : t }
const keyOf = (lead: any) => String(lead?.id || `${lead?.account?.company}|${lead?.opportunity?.molecule}`)

/** Days since the lead's newest dated evidence (or first qualification); NaN when undated. */
export function daysSinceSignal(lead: any, now = Date.now()): number {
  const dates = [...(lead?.evidence || []).map((e: any) => time(e.date)), time(lead?.opportunity?.first_qualified_at)]
    .filter(t => !Number.isNaN(t) && t <= now)
  return dates.length ? Math.floor((now - Math.max(...dates)) / DAY) : NaN
}

export function hasFdaFiling(lead: any): boolean {
  const types = (lead?.evidence || []).flatMap((e: any) => e.signal_types || [])
  return types.includes('regulatory_application') || Boolean(lead?.opportunity?.regulatory_application)
    || (lead?.evidence || []).some((e: any) => String(e.url || '').includes('fda.gov'))
}

export function isPursue(lead: any, analyses: Map<string, LeadAnalysis>): boolean {
  const verdict = analyses.get(lead?.id)?.verdict
  return verdict ? verdict === 'PURSUE' : String(lead?.opportunity?.priority || '').toUpperCase() === 'HOT'
}

const WINDOWS = [90, 180, 365, 730]
const MIN_PEAKS = 8

/**
 * Peaks for the leads with dated evidence, best scores first, at most MAX_PEAKS
 * so each stays clickable. The window is 90 days, widened (180, 365, 730 days,
 * then everything) until it holds enough leads to read. x and y are 0–1.
 */
export function buildChromatogram(leads: any[], filter: ChromFilter, analyses: LeadAnalysis[], now = Date.now()): { peaks: Peak[]; windowDays: number } {
  const byId = new Map(analyses.map(a => [a.opportunity_id, a]))
  const dated = leads
    .filter(l => filter === 'all' || (filter === 'pursue' ? isPursue(l, byId) : hasFdaFiling(l)))
    .map(lead => ({ lead, days: daysSinceSignal(lead, now), score: Math.max(0, Math.min(100, Number(lead?.opportunity?.score) || 0)) }))
    .filter(p => !Number.isNaN(p.days) && p.score > 0)
  const want = Math.min(MIN_PEAKS, dated.length)
  const oldest = dated.reduce((max, p) => Math.max(max, p.days), 0)
  const windowDays = WINDOWS.find(w => dated.filter(p => p.days <= w).length >= want) ?? Math.ceil((oldest + 1) / 30) * 30
  const peaks = dated
    .filter(p => p.days <= windowDays)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_PEAKS)
    .map(p => ({ ...p, key: keyOf(p.lead), x: EDGE + (1 - EDGE * 2) * (1 - p.days / windowDays), y: p.score / 100 }))
    .sort((a, b) => a.x - b.x)
  return { peaks: spread(peaks), windowDays }
}

export function windowLabel(days: number): string {
  if (days % 365 === 0) return days === 365 ? '1 year ago' : `${days / 365} years ago`
  if (days >= 360) return `${Math.round(days / 365 * 10) / 10} years ago`
  return `${days} days ago`
}

/** Nudge peaks (sorted by x) at least MIN_GAP apart, keeping them inside the edges. */
export function spread(peaks: Peak[]): Peak[] {
  const xs = peaks.map(p => p.x)
  for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + MIN_GAP)
  for (let i = xs.length - 1; i >= 0; i--) xs[i] = Math.min(xs[i], i === xs.length - 1 ? 1 - EDGE : xs[i + 1] - MIN_GAP)
  for (let i = 0; i < xs.length; i++) xs[i] = Math.max(xs[i], i === 0 ? EDGE : xs[i - 1] + MIN_GAP)
  return peaks.map((p, i) => ({ ...p, x: xs[i] }))
}

/** The trace: one narrow Gaussian per lead, the tallest wins where they meet (no merged plateaus). SVG path in a w×h box. */
export function tracePath(peaks: Peak[], w = 1000, h = 260, base = 230, top = 36, width = 7): string {
  const points: string[] = []
  for (let x = 0; x <= w; x += 2) {
    const y = peaks.reduce((max, p) => { const d = (x - p.x * w) / width; return Math.max(max, p.y * Math.exp(-d * d)) }, 0)
    points.push(`${x} ${(base - Math.min(y, 1) * (base - top)).toFixed(1)}`)
  }
  return 'M' + points.join(' L')
}

export function greeting(date = new Date()): string {
  const hour = date.getHours()
  return hour < 5 ? 'Working late' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}

/** A first name from the signed-in user's profile or email; empty when unknown. */
export function firstNameOf(user: any): string {
  const full = user?.user_metadata?.full_name || user?.user_metadata?.name || ''
  if (full) return String(full).split(/\s+/)[0]
  const local = String(user?.email || '').split('@')[0]
  if (!local || /^guest$/i.test(local)) return ''
  const word = local.split(/[._\-\d]+/)[0]
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : ''
}
