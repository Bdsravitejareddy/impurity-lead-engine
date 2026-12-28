import { isOffTarget } from './integrity'
import { closeScore } from '../lib/closeMatch'
export type CompanyOpportunityGroup = {
  companyId: string
  company: any
  opportunities: any[]
  moleculeCount: number
  maxScore: number
  priority: string
  signalCount: number
  evidenceBreakdown: string
  latestEvidence: string | null
  topContact: any | null
  topContactLinked?: boolean
  readiness: 'ready' | 'research'
}

const priorityRank: Record<string, number> = { HOT: 3, HIGH: 2, REVIEW: 1 }

function dateValue(value: any) {
  const parsed = value ? Date.parse(String(value)) : NaN
  return Number.isNaN(parsed) ? 0 : parsed
}

// What a source is, from its URL, in words a salesperson uses.
const EVIDENCE_KINDS: [RegExp, string, string][] = [
  [/clinicaltrials\.gov/i, 'trial', 'trials'],
  [/enforcement|recall/i, 'FDA recall', 'FDA recalls'],
  [/fda\.gov/i, 'FDA record', 'FDA records'],
  [/europepmc|pubmed|doi\.org|ncbi\.nlm/i, 'paper', 'papers'],
  [/patent/i, 'patent', 'patents'],
]

export function evidenceKind(url: string): [string, string] {
  const found = EVIDENCE_KINDS.find(([pattern]) => pattern.test(url || ''))
  return found ? [found[1], found[2]] : ['company web page', 'company web pages']
}

/** '5 trials · 1 FDA record': distinct sources behind a company's leads, by kind. */
export function describeEvidence(leads: any[]): string {
  const urls = new Set<string>(leads.flatMap((lead) => (lead.evidence || []).map((item: any) => String(item.url || item.source_key || item.title || ''))).filter(Boolean))
  const counts = new Map<string, [number, string, string]>()
  for (const url of urls) {
    const [one, many] = evidenceKind(url)
    const current = counts.get(one) || [0, one, many]
    counts.set(one, [current[0] + 1, one, many])
  }
  return Array.from(counts.values()).sort((a, b) => b[0] - a[0]).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(' · ')
}

function latestFor(lead: any) {
  return (lead.evidence || []).map((item: any) => item.date).filter(Boolean).sort((a: string, b: string) => dateValue(b) - dateValue(a))[0] || null
}

export function groupCompanyOpportunities(leads: any[]): CompanyOpportunityGroup[] {
  const groups = new Map<string, CompanyOpportunityGroup>()
  for (const lead of leads || []) {
    const companyId = String(lead.account?.company_id || lead.opportunity?.company_id || lead.account?.company || 'unknown-company')
    const existing = groups.get(companyId)
    if (existing) {
      existing.opportunities.push(lead)
      continue
    }
    groups.set(companyId, {
      companyId,
      company: lead.account || { company: 'Unknown company' },
      opportunities: [lead],
      moleculeCount: 0,
      maxScore: 0,
      priority: 'REVIEW',
      signalCount: 0,
      evidenceBreakdown: '',
      latestEvidence: null,
      topContact: null,
      readiness: 'research',
    })
  }
  return Array.from(groups.values()).map((group) => {
    const opportunities = [...group.opportunities].sort((a, b) => {
      const p = (priorityRank[b.opportunity?.priority] || 0) - (priorityRank[a.opportunity?.priority] || 0)
      return p || Number(b.opportunity?.score || 0) - Number(a.opportunity?.score || 0)
    })
    const latest = opportunities.flatMap((lead) => lead.evidence || []).map((item: any) => item.date).filter(Boolean).sort((a: string, b: string) => dateValue(b) - dateValue(a))[0] || null
    const signalKeys = new Set(opportunities.flatMap((lead) => (lead.evidence || []).flatMap((item: any) => (item.signal_types || []).map((signal: string) => `${item.url || item.source_key || item.title || 'source'}:${signal}`))))
    // People linked to a molecule first; otherwise the best person on file at the
    // company (AstraZeneca has ten, none yet tied to Olaparib), marked as such.
    const byFit = (a: any, b: any) => Number(b.role_fit_score || b.confidence || 0) - Number(a.role_fit_score || a.confidence || 0)
    // Off-target roles (CEO, finance, sales, HR…) are never the person shown for a company.
    const contacts = opportunities.flatMap((lead) => lead.contacts || []).filter((c: any) => !isOffTarget(c)).sort(byFit)
    const companyContacts = opportunities.flatMap((lead) => lead.other_company_contacts || []).filter((c: any) => !isOffTarget(c)).sort(byFit)
    return {
      ...group,
      opportunities,
      moleculeCount: opportunities.length,
      maxScore: Math.max(...opportunities.map((lead) => Number(lead.opportunity?.score || 0)), 0),
      priority: opportunities[0]?.opportunity?.priority || 'REVIEW',
      signalCount: signalKeys.size,
      evidenceBreakdown: describeEvidence(opportunities),
      latestEvidence: latest,
      topContact: contacts[0] || companyContacts[0] || null,
      topContactLinked: contacts.length > 0,
      readiness: opportunities.some((lead) => (lead.contacts || []).length > 0) ? 'ready' : 'research',
    }
  }).sort((a, b) => (priorityRank[b.priority] || 0) - (priorityRank[a.priority] || 0) || b.maxScore - a.maxScore || dateValue(b.latestEvidence) - dateValue(a.latestEvidence))
}

const DAY_MS = 86_400_000

/** True when the lead first qualified within the last `days` days. */
export function isNewLead(lead: any, days: number, now = Date.now()): boolean {
  const first = dateValue(lead?.opportunity?.first_qualified_at)
  return first > 0 && now - first <= days * DAY_MS
}

/** Newest leads first, by the date each first qualified; undated leads last. */
export function newestLeads(leads: any[], limit = 15): any[] {
  return [...(leads || [])]
    .sort((a, b) => dateValue(b?.opportunity?.first_qualified_at) - dateValue(a?.opportunity?.first_qualified_at) || Number(b?.opportunity?.score || 0) - Number(a?.opportunity?.score || 0))
    .slice(0, limit)
}

/** The words a close-match search looks at for one lead: company, molecule and contacts. */
const leadSearchText = (lead: any, group: any) => [group.company?.company, lead.account?.company, lead.opportunity?.molecule, lead.opportunity?.molecule_name,
  ...(lead.contacts || []).flatMap((c: any) => [c?.name, c?.display_name, c?.title])].filter(Boolean).join(' ')

/** close: match typos ("sun pharam") instead of exact text; used when the exact search finds nothing. */
export function filterCompanyOpportunityGroups(groups: CompanyOpportunityGroup[], options: { query?: string; priority?: string; readiness?: string; newWithin?: number; region?: string; now?: number; close?: boolean } = {}) {
  const query = String(options.query || '').trim().toLowerCase()
  return groups.map((group) => {
    const opportunities = group.opportunities.filter((lead) => {
      const matchesQuery = !query || (options.close ? closeScore(query, leadSearchText(lead, group)) !== null : JSON.stringify(lead).toLowerCase().includes(query) || String(group.company?.company || '').toLowerCase().includes(query))
      const matchesPriority = !options.priority || lead.opportunity?.priority === options.priority
      const matchesReadiness = !options.readiness || options.readiness === ((lead.contacts || []).length ? 'ready' : 'research')
      const matchesNew = !options.newWithin || isNewLead(lead, options.newWithin, options.now)
      const matchesRegion = !options.region || (lead.account?.region || 'INTERNATIONAL') === options.region
      return matchesQuery && matchesPriority && matchesReadiness && matchesNew && matchesRegion
    })
    if (!opportunities.length) return null
    // Score, priority, latest date and contact describe only the leads still shown.
    return opportunities.length === group.opportunities.length ? group : { ...groupCompanyOpportunities(opportunities)[0], company: group.company, companyId: group.companyId }
  }).filter(Boolean) as CompanyOpportunityGroup[]
}

export function moleculeEvidenceLabel(section: any) {
  const status = String(section?.evidence_status || 'UNKNOWN').toUpperCase()
  return status === 'SUPPORTED' ? 'Evidence-backed summary' : status === 'PARTIAL' ? 'Partial summary — limited public evidence' : 'Intelligence research pending'
}
