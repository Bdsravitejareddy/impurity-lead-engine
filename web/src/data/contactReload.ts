// Reloads one contact's saved intelligence (career, education, claims, sources…)
// so its page can update as soon as a paste is saved, without reloading the
// whole dashboard. Uses the same columns as the full load (supabaseAdapter).
import { normalizeContactIntelligence } from './contactIntelligence'

export async function reloadContact(db: any, id: string): Promise<{ contact: any; intelligence: any }> {
  const of = (table: string, columns = '*') => db.from(table).select(columns).eq('contact_id', id)
  const [contact, sources, evidence, positions, education, works, problems, themes, jtbd, claims, notes, history, conflicts, researchRuns] = await Promise.all([
    db.from('contacts').select('id,display_name,title,department,profile_url,primary_email,email_status').eq('id', id).maybeSingle(),
    of('contact_sources', 'id,contact_id,url,title,publisher,source_type,source_date,accessed_at,status,evidence_strength,why_used,why_not_used,rejection_reason,source_kind,processing_status,extraction_json'),
    of('contact_evidence', 'contact_id,source_url,evidence_type,observed_at,evidence_text,source_type,metadata_json'),
    of('contact_positions', 'id,contact_id,title,company_name,department,start_date,end_date,attribution,confidence,source_ids'),
    of('contact_education'),
    of('contact_works', 'id,contact_id,work_type,title,work_date,person_role,company_context,topic,molecules,technical_themes,problem_addressed,methods,contribution,attribution,confidence,source_ids'),
    of('contact_problems'), of('contact_themes'), of('contact_jtbd'),
    of('contact_claims', 'id,contact_id,claim_type,claim_text,provenance,confidence,source_ids,opportunity_id,created_at'),
    of('contact_notes'),
    of('contact_history').order('changed_at', { ascending: false }),
    of('contact_conflicts').eq('status', 'OPEN'),
    of('contact_research_runs').order('created_at', { ascending: false }),
  ])
  const rows = (r: any) => (r?.error ? [] : r?.data || [])
  const intelligence = normalizeContactIntelligence(id, {
    sources: rows(sources), evidence: rows(evidence), positions: rows(positions), education: rows(education), works: rows(works),
    problems: rows(problems), themes: rows(themes), jtbd: rows(jtbd), claims: rows(claims), notes: rows(notes), history: rows(history),
    conflicts: rows(conflicts), researchRuns: rows(researchRuns),
  })
  return { contact: contact?.data || null, intelligence }
}

/** The dashboard data with one contact's fields and intelligence replaced (in the people list and in every lead). */
export function patchContact(data: any, id: string, fresh: { contact: any; intelligence: any }): any {
  if (!data) return data
  const c = fresh.contact || {}
  const fields = {
    ...(c.title !== undefined ? { title: c.title } : {}),
    ...(c.display_name ? { display_name: c.display_name, name: c.display_name } : {}),
    ...(c.profile_url !== undefined ? { profile_url: c.profile_url } : {}),
    ...(c.department !== undefined ? { function: c.department } : {}),
    intelligence: fresh.intelligence,
  }
  const fix = (x: any) => (x && x.id === id ? { ...x, ...fields } : x)
  return {
    ...data,
    canonicalContacts: (data.canonicalContacts || []).map(fix),
    leads: (data.leads || []).map((l: any) => (l.contacts || []).some((x: any) => x?.id === id) ? { ...l, contacts: l.contacts.map(fix) } : l),
  }
}
