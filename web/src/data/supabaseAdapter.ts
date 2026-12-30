import { sourceLink } from '../lib/sourceLink'
import { supabase } from './supabase'
import { emptyIntelligence, normalizeContactIntelligence } from './contactIntelligence'
import { buildCanonicalContacts, groupEvidenceBySource, rankContactsForOpportunity, isOffTarget, readCurrentRoleConfidence, summarizeOpportunityMetrics, summarizeWorkState } from './integrity'
import { DEFAULT_QUERY_TIMEOUT_MS, loadWithTimeout } from './loadGuard'
import { isInactiveComparator } from '../lib/leadQuality'
import { summarizeByContact } from './outreachStore'
import { personBrief } from '../lib/personBrief'
import { buildPitchKit } from '../lib/pitchKit'

export const CORE_QUERY_TIMEOUT_MS = DEFAULT_QUERY_TIMEOUT_MS
export const SECONDARY_QUERY_TIMEOUT_MS = 6_000
// Contact 360 is a first-class production read model. Keep its source,
// claim, and work reads bounded, but give their small projected payloads a
// realistic chance to arrive before reporting a degraded evidence state.
export const CONTACT_INTELLIGENCE_QUERY_TIMEOUT_MS = 8_000

// PostgREST caps every response (1,000 rows by default). An unbounded read
// that is not paged silently drops everything past the cap, which previously
// left companies, molecules and signals pinned at exactly 1,000.
export const PAGE_SIZE = 1_000

// Daily runs before the stored-lead fix wrote this over the real evidence summary;
// show the pair's signal types instead until the rescore restores the rationale.
const STORED_PLACEHOLDER_RATIONALE = 'existing qualified opportunity'

type QueryResponse = { data: any[] | null; error: any | null; degraded?: boolean }
type QueryBuilder = (signal: AbortSignal) => PromiseLike<QueryResponse>

// Reads every page of a query. A stable tiebreaker order is required so rows
// cannot shift between pages while they are being read.
export function paged(build: (signal: AbortSignal) => any, orderKeys: string[] = ['id'], pageSize = PAGE_SIZE): QueryBuilder {
  return async signal => {
    const rows: any[] = []
    for (let from = 0; ; from += pageSize) {
      const query = orderKeys.reduce((q, key) => q.order(key, { ascending: true }), build(signal))
      const { data, error } = await query.range(from, from + pageSize - 1)
      if (error) return { data: null, error }
      rows.push(...(data ?? []))
      if (!data || data.length < pageSize) return { data: rows, error: null }
    }
  }
}

const SIGNAL_COLUMNS = 'id,company_id,molecule_id,source_type,signal_type,source_url,source_record_id,evidence_text,event_date,confidence,base_weight,fingerprint'
const chunk = <T,>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size))

/** Signals of the opportunity company + molecule pairs, through the dashboard_signals()
 *  database function: listing every id in the URL grew past the API gateway's length limit
 *  (~18k characters with 228 companies) and the request was refused. It needs no ids, so it
 *  starts with the first reads. */
export const signalsViaFunction = (): QueryBuilder => paged(signal => supabase!.rpc('dashboard_signals').select(SIGNAL_COLUMNS).order('event_date', { ascending: false }).abortSignal(signal))

/** Fallback when the function is unavailable: the ids sent in small batches. */
export function signalsViaBatches(companyIds: string[], moleculeIds: string[]): QueryBuilder {
  return async signal => {
    if (!companyIds.length || !moleculeIds.length) return { data: [], error: null }
    const parts = await Promise.all(chunk(companyIds, 40).flatMap(cs => chunk(moleculeIds, 80).map(ms =>
      paged(sig => supabase!.from('signals').select(SIGNAL_COLUMNS).in('company_id', cs).in('molecule_id', ms).order('event_date', { ascending: false }).abortSignal(sig))(signal))))
    const failed = parts.find(p => p.error)
    if (failed) return failed
    const seen = new Set<string>()
    const rows = parts.flatMap(p => p.data ?? []).filter((r: any) => !seen.has(r.id) && seen.add(r.id))
    rows.sort((a: any, b: any) => String(b.event_date || '').localeCompare(String(a.event_date || '')))
    return { data: rows, error: null }
  }
}

function recordQueryFailure(name: string, diagnostics: string[]) {
  const code = `supabase_query_failed:${name}`
  diagnostics.push(code)
  if (typeof console !== 'undefined' && typeof console.warn === 'function') console.warn(code)
  return new Error(code)
}

async function runCoreQuery(name: string, query: QueryBuilder, diagnostics: string[], timeoutMs: number): Promise<QueryResponse> {
  const result = await loadWithTimeout(name, query, { timeoutMs, diagnostics })
  if (result.error) throw recordQueryFailure(name, diagnostics)
  return result
}

async function runOptionalQuery(name: string, query: QueryBuilder, diagnostics: string[], timeoutMs: number): Promise<QueryResponse> {
  try {
    return await runCoreQuery(name, query, diagnostics, timeoutMs)
  } catch {
    // Secondary intelligence is allowed to degrade to an empty read model. The
    // diagnostic remains available to the caller and the console without
    // fabricating any evidence.
    return { data: [], error: null, degraded: true }
  }
}

export async function loadSupabaseData(options: { queryTimeoutMs?: number } = {}) {
  if (!supabase) throw new Error('supabase_not_configured')
  const timeoutMs = options.queryTimeoutMs ?? CORE_QUERY_TIMEOUT_MS
  const secondaryTimeoutMs = Math.min(timeoutMs, SECONDARY_QUERY_TIMEOUT_MS)
  const contactIntelligenceTimeoutMs = Math.min(timeoutMs, CONTACT_INTELLIGENCE_QUERY_TIMEOUT_MS)
  const diagnostics: string[] = []
  // These reads enrich Contact 360, molecule intelligence and diagnostics. A
  // slow or unavailable secondary table must not make the executive dashboard
  // unusable; its named failure remains visible in loadDiagnostics.
  function loadSecondary() {
    return Promise.all([
    // Optional: the outreach log arrives with its migration and must not block the dashboard before.
    runOptionalQuery('contact_touches', paged(signal => supabase!.from('contact_touches').select('id,contact_id,occurred_at,channel,direction,outcome,next_step,next_step_due').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('opportunity_contacts', paged(signal => supabase!.from('opportunity_contacts').select('opportunity_id,contact_id,role_fit_score,rank,rationale').abortSignal(signal), ['opportunity_id', 'contact_id']), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_evidence', paged(signal => supabase!.from('contact_evidence').select('contact_id,source_url,evidence_type,observed_at,evidence_text,source_type,metadata_json').abortSignal(signal)), diagnostics, contactIntelligenceTimeoutMs),
    runOptionalQuery('crawl_runs', signal => supabase!.from('crawl_runs').select('id,started_at,completed_at,source_adapter,status,records_seen,records_inserted,errors,duration_seconds').order('started_at', { ascending: false }).limit(10).abortSignal(signal), diagnostics, secondaryTimeoutMs),
    // metrics_json is granted separately (see the crawl_runs_metrics_select
    // migration) so an ungranted column cannot hide the whole crawler status.
    runOptionalQuery('crawl_run_metrics', signal => supabase!.from('crawl_runs').select('id,metrics_json').order('started_at', { ascending: false }).limit(10).abortSignal(signal), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_sources', paged(signal => supabase!.from('contact_sources').select('id,contact_id,url,title,publisher,source_type,source_date,accessed_at,status,evidence_strength,why_used,why_not_used,rejection_reason,source_kind,processing_status,extraction_json').abortSignal(signal)), diagnostics, contactIntelligenceTimeoutMs),
    runOptionalQuery('contact_positions', paged(signal => supabase!.from('contact_positions').select('id,contact_id,title,company_name,department,start_date,end_date,attribution,confidence,source_ids').abortSignal(signal)), diagnostics, contactIntelligenceTimeoutMs),
    runOptionalQuery('contact_education', paged(signal => supabase!.from('contact_education').select('*').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_works', paged(signal => supabase!.from('contact_works').select('id,contact_id,work_type,title,work_date,person_role,company_context,topic,molecules,technical_themes,problem_addressed,methods,contribution,attribution,confidence,source_ids').abortSignal(signal)), diagnostics, contactIntelligenceTimeoutMs),
    runOptionalQuery('contact_problems', paged(signal => supabase!.from('contact_problems').select('*').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_themes', paged(signal => supabase!.from('contact_themes').select('*').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_jtbd', paged(signal => supabase!.from('contact_jtbd').select('*').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_claims', paged(signal => supabase!.from('contact_claims').select('id,contact_id,claim_type,claim_text,provenance,confidence,source_ids,opportunity_id,created_at').abortSignal(signal)), diagnostics, contactIntelligenceTimeoutMs),
    runOptionalQuery('contact_notes', paged(signal => supabase!.from('contact_notes').select('*').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_history', paged(signal => supabase!.from('contact_history').select('*').order('changed_at', { ascending: false }).abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_conflicts', paged(signal => supabase!.from('contact_conflicts').select('*').eq('status','OPEN').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('contact_research_runs', paged(signal => supabase!.from('contact_research_runs').select('*').order('created_at', { ascending: false }).abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('targeted_research_jobs', signal => supabase!.from('targeted_research_jobs').select('*').order('created_at', { ascending: false }).limit(100).abortSignal(signal), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('agent_research_jobs', signal => supabase!.from('agent_research_jobs').select('*').order('created_at', { ascending: false }).limit(100).abortSignal(signal), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('agent_research_submissions', signal => supabase!.from('agent_research_submissions').select('id,agent_job_id,validation_status,submitted_at,processed_at').order('submitted_at', { ascending: false }).limit(100).abortSignal(signal), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('molecule_intelligence_sections', paged(signal => supabase!.from('molecule_intelligence_sections').select('*').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('research_claims', paged(signal => supabase!.from('research_claims').select('id,entity_id,claim_type,claim_text,source_url,source_class,attribution,provenance,confidence,created_at').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
    runOptionalQuery('research_entities', paged(signal => supabase!.from('research_entities').select('id,entity_type,canonical_name,metadata_json').abortSignal(signal)), diagnostics, secondaryTimeoutMs),
  ])
  }
  // Every read starts at once (each is a 1–2 s round trip from India): the core reads, the
  // signals (the database function needs no ids) and the Contact 360 / diagnostics reads below.
  const earlySignals = loadWithTimeout('signals', signalsViaFunction(), { timeoutMs }).catch(() => null)
  const secondaryReads = loadSecondary()
  // These reads are required to render the live opportunity/contact model.
  // Every request receives an AbortSignal and has a hard deadline.
  // Soft merges are read alongside: after duplicate companies are merged, an
  // opportunity can sit on the kept row while its signals sit on a merged twin,
  // so the signals read below needs them. Optional so the dashboard keeps
  // working before the soft-merge migration.
  const [opportunities, allOpportunities, signalTotal, contacts, companies, moleculeTotal, companyMerges] = await Promise.all([
    runCoreQuery('opportunities', paged(signal => supabase!.from('opportunities').select('*, companies(*), molecules(*)').gte('score', 50).neq('status', 'dismissed').order('score', { ascending: false }).abortSignal(signal)), diagnostics, timeoutMs),
    runCoreQuery('all_opportunities', paged(signal => supabase!.from('opportunities').select('id,status,score,priority,company_id,molecule_id,molecules(canonical_name)').abortSignal(signal)), diagnostics, timeoutMs),
    // Totals only: downloading every signal and molecule row (~10k and ~4k)
    // to count them exceeded the query deadline.
    runCoreQuery('signals_count', signal => supabase!.from('signals').select('id', { count: 'exact', head: true }).abortSignal(signal) as any, diagnostics, timeoutMs),
    runCoreQuery('contacts', paged(signal => supabase!.from('contacts').select('id,company_id,display_name,title,department,profile_url,primary_email,email_status,primary_phone,phone_status,role_fit_score,contact_confidence,technical_relevance,quality_diagnostics,last_verified_at,merged_into_contact_id').is('merged_into_contact_id', null).is('hidden_reason', null).abortSignal(signal)), diagnostics, timeoutMs),
    runCoreQuery('companies', paged(signal => supabase!.from('companies').select('id,legal_name,normalized_name,domain,country,region,company_type').abortSignal(signal)), diagnostics, timeoutMs),
    runCoreQuery('molecules_count', signal => supabase!.from('molecules').select('id', { count: 'exact', head: true }).abortSignal(signal) as any, diagnostics, timeoutMs),
    runOptionalQuery('company_merges', paged(signal => supabase!.from('companies').select('id,merged_into_company_id').not('merged_into_company_id', 'is', null).abortSignal(signal)), diagnostics, timeoutMs),
  ])
  const survivorOf = resolveCompanyMerges(companyMerges.data ?? [])
  const opportunityCompanies = new Set((allOpportunities.data ?? []).map((o: any) => survivorOf(o.company_id)).filter(Boolean))
  const opportunityCompanyIds = Array.from(new Set([
    ...(allOpportunities.data ?? []).map((o: any) => o.company_id),
    ...(companyMerges.data ?? []).filter((row: any) => opportunityCompanies.has(survivorOf(row.id))).map((row: any) => row.id),
  ].filter(Boolean)))
  // The dashboard shows evidence only for opportunity pairs, so read just the
  // signals of those companies (with their merged twins) and molecules.
  const opportunityMoleculeIds = Array.from(new Set((allOpportunities.data ?? []).map((o: any) => o.molecule_id).filter(Boolean)))
  const fromFunction = await earlySignals
  const signals = fromFunction && !fromFunction.error ? fromFunction
    : await runCoreQuery('signals', signalsViaBatches(opportunityCompanyIds, opportunityMoleculeIds), diagnostics, timeoutMs)

  const [contactTouches, opportunityContacts, contactEvidence, runs, runMetrics, sources, positions, education, works, problems, themes, jtbd, claims, notes, history, conflicts, researchRuns, targetedJobs, agentJobs, agentSubmissions, moleculeSections, researchClaims, researchEntities] = await secondaryReads
  const loadDiagnostics = { degraded: diagnostics.length > 0, codes: diagnostics }
  const companyById = new Map((companies.data ?? []).map((company: any) => [company.id, company]))
  const intelTables = {sources: sources.data ?? [], evidence: contactEvidence.data ?? [], positions: positions.data ?? [], education: education.data ?? [], works: works.data ?? [], problems: problems.data ?? [], themes: themes.data ?? [], jtbd: jtbd.data ?? [], claims: claims.data ?? [], notes: notes.data ?? [], history: history.data ?? [], conflicts: conflicts.data ?? [], researchRuns: researchRuns.data ?? []}
  const contactEvidenceById = new Map<string, any[]>()
  ;(contactEvidence.data ?? []).forEach((e: any) => { const items = contactEvidenceById.get(e.contact_id) ?? []; if (!items.some((x: any) => x.source_url === e.source_url && x.evidence_type === e.evidence_type)) items.push(e); contactEvidenceById.set(e.contact_id, items) })
  const linksByOpportunity = new Map<string, any[]>()
  ;(opportunityContacts.data ?? []).forEach((link: any) => { const list = linksByOpportunity.get(link.opportunity_id) ?? []; list.push(link); linksByOpportunity.set(link.opportunity_id, list) })
  const outreachByContact = summarizeByContact(contactTouches.data ?? [])
  const contactByCompany = new Map<string, any[]>()
  const companyNames = new Map<string, string>()
  ;(companies.data ?? []).forEach((company: any) => { if (company.id) companyNames.set(company.id, company.legal_name || company.normalized_name || 'Unknown company') })
  ;(contacts.data ?? []).map((c: any) => ({ ...c, company_id: survivorOf(c.company_id) })).forEach((c: any) => {
    const list = contactByCompany.get(c.company_id) ?? []
    const evidence = contactEvidenceById.get(c.id) ?? []
    const metadata = evidence.map((e: any) => e.metadata_json || {}).reduce((acc: any, item: any) => ({ ...acc, ...item }), {})
    list.push({ id: c.id, company_id: c.company_id, outreach: outreachByContact.get(c.id) ?? null, display_name: c.display_name, name: c.display_name, title: c.title, function: c.department, profile_url: c.profile_url, email: c.primary_email, email_status: c.email_status, mailbox_verified: c.email_status === 'VERIFIED_PUBLIC', phone: c.primary_phone, phone_status: c.phone_status, role_fit_score: c.role_fit_score, confidence: Number(c.contact_confidence ?? 0), contact_confidence: c.contact_confidence, identity_confidence: c.contact_confidence, technical_relevance: c.technical_relevance, quality: c.quality_diagnostics?.score ?? null, quality_diagnostics: c.quality_diagnostics, current_role_confidence: readCurrentRoleConfidence(c), last_verified_at: c.last_verified_at, current_status: metadata.current_status || (evidence.some((e: any) => ['company_site','company_profile','professional_profile','conference','company_press','company_pdf','association','registry'].includes(e.source_type)) ? 'PROFESSIONAL_PROFILE' : 'UNKNOWN'), evidence_urls: evidence.map((e: any) => e.source_url).filter(Boolean), evidence, professional_themes: metadata.professional_themes || [], jtbd: metadata.jtbd || metadata.inferred_jtbd || [], why: metadata.why || metadata.observed_context, recommended_channel: metadata.recommended_channel, intelligence_availability: { sources: !sources.degraded, claims: !claims.degraded, works: !works.degraded }, intelligence: normalizeContactIntelligence(c.id, intelTables) })
    contactByCompany.set(c.company_id, list)
  })
  const signalByPair = new Map<string, any[]>()
  ;(signals.data ?? []).forEach((s: any) => { const key = `${survivorOf(s.company_id)}:${s.molecule_id}`; const list = signalByPair.get(key) ?? []; list.push(s); signalByPair.set(key, list) })
  const opportunityRows = dedupeOpportunities((opportunities.data ?? []).filter((o: any) => !isInactiveComparator(o.molecules?.canonical_name)).map((row: any) => ({ ...row, company_id: survivorOf(row.company_id), companies: companyById.get(survivorOf(row.company_id)) ?? row.companies })))
  const leads = opportunityRows.map((o: any) => {
    const company = o.companies ?? {}; const molecule = o.molecules ?? {}; const pair = signalByPair.get(`${o.company_id}:${o.molecule_id}`) ?? []
    const links = (o.merged_ids as string[]).flatMap(id => linksByOpportunity.get(id) ?? []).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
    const linkedIds = new Set(links.map((link: any) => link.contact_id))
    const companyContacts = [...(contactByCompany.get(o.company_id) ?? [])]
    // Linked people in roles we don't sell to (CEO, finance, sales…) move to "Other people at company".
    const primaryContacts = rankContactsForOpportunity(companyContacts.filter((contact: any) => linkedIds.has(contact.id) && !isOffTarget(contact)))
    const otherCompanyContacts = rankContactsForOpportunity(companyContacts.filter((contact: any) => !linkedIds.has(contact.id) || isOffTarget(contact)))
    const intelligence = primaryContacts.reduce((acc: any, contact: any) => {
      const intel = contact.intelligence || {}
      ;(['observed', 'inferred', 'unknown'] as const).forEach(key => { acc[key].push(...(intel.claims || []).filter((claim: any) => key === 'observed' ? claim.provenance === 'OBSERVED' : key === 'inferred' ? claim.provenance === 'INFERRED' : claim.provenance === 'UNKNOWN').map((claim: any) => claim.claim_text || claim.statement || claim.basis).filter(Boolean)) })
      acc.observed.push(...(intel.works || []).filter((work: any) => work.attribution === 'PERSON_DIRECT').map((work: any) => `Person-direct work: ${work.title}`).filter(Boolean))
      acc.inferred.push(...(intel.themes || []).map((theme: any) => `Professional theme: ${theme.theme}`).filter(Boolean), ...(intel.jtbd || []).map((job: any) => `Likely JTBD: ${job.statement}`).filter(Boolean))
      return acc
    }, { observed: [], inferred: [], unknown: [] })
    const groupedEvidence = groupEvidenceBySource(pair.map((s: any) => ({ title: `${s.signal_type} evidence`, url: sourceLink(s.source_url), source: s.source_type, date: s.event_date, technical_context: s.evidence_text, signal_types: [s.signal_type], source_record_id: s.source_record_id })))
    const sections = (moleculeSections.data || []).filter((section: any) => section.molecule_id === o.molecule_id)
    const personBriefs = primaryContacts.slice(0, 4).map((contact: any) => personBrief(contact, molecule.canonical_name || ''))
    const pitch = buildPitchKit(company.legal_name || company.normalized_name || 'This company', molecule.canonical_name || 'this molecule', pair)
    return { id: o.id, account: { company: company.legal_name || company.normalized_name, company_id: o.company_id, domain: company.domain, country: company.country, region: company.region || 'INTERNATIONAL', buyer_type: company.company_type || 'pharmaceutical manufacturer/developer' }, opportunity: { molecule: molecule.canonical_name, molecule_id: o.molecule_id, company_id: o.company_id, regulatory_application: pair.find((s: any) => s.source_record_id)?.source_record_id, score: o.score, priority: o.priority, technical_relevance: o.rationale === STORED_PLACEHOLDER_RATIONALE ? (Array.from(new Set(pair.map((s: any) => String(s.signal_type || '').replaceAll('_', ' ')).filter(Boolean))).join('; ') || o.rationale) : o.rationale, first_qualified_at: o.first_qualified_at, last_signal_at: o.last_signal_at, urgency_bonus: 0 }, evidence: groupedEvidence, moleculeIntelligence: sections, contacts: primaryContacts, other_company_contacts: otherCompanyContacts, person_briefs: personBriefs, person_intelligence: { observed: Array.from(new Set(intelligence.observed)), inferred: Array.from(new Set(intelligence.inferred)), unknown: intelligence.unknown.length ? Array.from(new Set(intelligence.unknown)) : (primaryContacts.length ? [] : ['No validated person intelligence is available for this opportunity yet.']) }, why_svak: pitch, outreach: { personalization_hook: pitch.personalization_hook, discovery_question: pitch.discovery_question, value_hypothesis: pitch.value_hypothesis } }
  })
  const metricsByRun = new Map((runMetrics.data ?? []).map((row: any) => [row.id, row.metrics_json]))
  const latestRun = runs.data?.[0] ? { ...runs.data[0], metrics_json: metricsByRun.get(runs.data[0].id) ?? null } : undefined
  const productOpportunities = dedupeOpportunities((allOpportunities.data ?? []).filter((opportunity: any) => !isInactiveComparator(opportunity.molecules?.canonical_name)).map((opportunity: any) => ({ ...opportunity, company_id: survivorOf(opportunity.company_id) })))
  const canonicalOpportunityDetails = productOpportunities.map((opportunity: any) => ({ ...opportunity, molecule_name: opportunity.molecules?.canonical_name }))
  const canonicalSources = [
    ...(sources.data ?? []),
    ...(contactEvidence.data ?? []).filter((row: any) => row.source_url).map((row: any) => ({ contact_id: row.contact_id, url: row.source_url, source_url: row.source_url, status: 'USED' })),
  ]
  const canonicalContacts = buildCanonicalContacts(Array.from(contactByCompany.values()).flat(), opportunityContacts.data ?? [], canonicalSources, companyNames, canonicalOpportunityDetails).map((c: any) => ({ ...c, region: companyById.get(c.company_id)?.region || 'INTERNATIONAL' }))
  const latestTargeted = targetedJobs.data?.[0]
  const workExport = summarizeWorkState(agentJobs.data ?? [], agentSubmissions.data ?? [])
  const workIngestion = summarizeWorkState(agentJobs.data ?? [], agentSubmissions.data ?? [])
  const moleculeIntelligence = Object.fromEntries((moleculeSections.data || []).reduce((map: Map<string, any[]>, section: any) => { const rows = map.get(section.molecule_id) || []; rows.push(section); map.set(section.molecule_id, rows); return map }, new Map<string, any[]>()))
  const moleculeEntityIds = new Map<string, string>()
  ;(researchEntities.data || []).filter((entity: any) => entity.entity_type === 'MOLECULE').forEach((entity: any) => { const moleculeId = entity.metadata_json?.molecule_id; if (moleculeId) moleculeEntityIds.set(entity.id, moleculeId) })
  const moleculeClaims = Object.fromEntries((researchClaims.data || []).reduce((map: Map<string, any[]>, claim: any) => { const moleculeId = moleculeEntityIds.get(claim.entity_id); if (!moleculeId) return map; const rows = map.get(moleculeId) || []; rows.push(claim); map.set(moleculeId, rows); return map }, new Map<string, any[]>()))
  const opportunityMetrics = summarizeOpportunityMetrics(productOpportunities)
  return { leads, canonicalContacts, moleculeIntelligence, moleculeClaims, researchClaims: researchClaims.data || [], candidates: [], pipeline: { crawler: latestRun || null, contactResearch: researchRuns.data?.[0] || null, targetedResearch: latestTargeted || null, workExport, workIngestion }, loadDiagnostics, metrics: { opportunities_total: opportunityMetrics.total, qualified_ge_50: opportunityMetrics.qualified, hot: opportunityMetrics.hot, high: opportunityMetrics.high, review: opportunityMetrics.review, crawler: latestRun, companies_count: (companies.data ?? []).filter((company: any) => survivorOf(company.id) === company.id).length, molecules_count: (moleculeTotal as any).count ?? 0, signals_count: (signalTotal as any).count ?? 0, canonical_contacts: canonicalContacts.length, opportunity_contact_links: opportunityContacts.data?.length ?? 0 } }
}

// After company merges one company can hold the same molecule twice (Zydus and
// "ZYDUS" both had mirabegron). Keep one lead per company and molecule: the
// highest score, carrying every merged row's id so their contact links survive.
export function dedupeOpportunities<T extends { id: string; company_id: string; molecule_id: string; score?: number | null }>(rows: T[]): (T & { merged_ids: string[] })[] {
  const byPair = new Map<string, T & { merged_ids: string[] }>()
  for (const row of rows) {
    const key = `${row.company_id}:${row.molecule_id}`
    const seen = byPair.get(key)
    if (!seen) { byPair.set(key, { ...row, merged_ids: [row.id] }); continue }
    const ids = [...seen.merged_ids, row.id]
    byPair.set(key, Number(row.score || 0) > Number(seen.score || 0) ? { ...row, merged_ids: ids } : { ...seen, merged_ids: ids })
  }
  return Array.from(byPair.values())
}

// Maps a company id to the survivor of its soft merge (following chains), or
// to itself when it was never merged.
export function resolveCompanyMerges(merges: { id: string; merged_into_company_id: string | null }[]) {
  const mergedInto = new Map(merges.filter(row => row.merged_into_company_id).map(row => [row.id, row.merged_into_company_id as string]))
  return (id: string) => {
    let current = id
    for (let depth = 0; depth < 10 && mergedInto.has(current); depth++) current = mergedInto.get(current)!
    return current
  }
}
