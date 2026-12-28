// Saves a supplied professional profile (pasted, uploaded or typed) for one contact:
// the source, its claims, career, education, work, themes, persona, problems and JTBD,
// and the contact's title / profile link. Used by Contact 360 and the background
// clipboard queue. Throws with a readable message when a write fails.
import { inferProfileJtbd, inferProfilePersona, inferProfileProblems, PROFILE_PARSER_VERSION, researchQueries } from './contactIntelligence'
import { normalizeProfileRows, profileSourceKey } from './profilePersistence'

export const hashText = (value: string) => { let hash = 2166136261; for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619) } return (hash >>> 0).toString(16) }

export async function saveSuppliedProfile(db: any, contact: any, payload: any, completenessScore = 0): Promise<{ claims: number; positions: number; education: number }> {
  const write=async(label:string, result:any)=>{if(result?.error) throw new Error(`${label}: ${result.error.message||'Supabase request failed'}`); return result}
  const safeDate=(value:any)=>{if(!value)return null;const text=String(value).trim();if(/^\d{4}$/.test(text))return text+'-01-01';if(/^\d{4}[-/]\d{1,2}([-/]\d{1,2})?$/.test(text)){const parts=text.split(/[-\/]/).map(Number);return parts.length===2?`${parts[0]}-${String(parts[1]).padStart(2,'0')}-01`:`${parts[0]}-${String(parts[1]).padStart(2,'0')}-${String(parts[2]).padStart(2,'0')}`}return null}
    const profile=payload.profile
    const hash=payload.raw?hashText(payload.raw):null
    const sourceUrlFinal=profileSourceKey(contact.id,payload.url,payload.raw)
    const previous=await write('Check existing source',await db.from('contact_sources').select('id,status,content_hash,extraction_json').eq('contact_id',contact.id).eq('url',sourceUrlFinal).maybeSingle())
    const source=await write('Save supplied source',await db.from('contact_sources').upsert({
      contact_id:contact.id,url:sourceUrlFinal,title:payload.filename?('Supplied professional profile — '+payload.filename):'Supplied professional profile',publisher:'User supplied',source_type:'PROFESSIONAL_PROFILE',source_kind:'USER_SUPPLIED_PROFESSIONAL_SOURCE',source_description:payload.filename?('Supplied file: '+payload.filename):'Pasted or manually entered professional profile',raw_content:payload.raw||null,extraction_json:{...profile,parser_version:PROFILE_PARSER_VERSION},content_hash:hash,status:profile.claims?.length?'USED':'PENDING_REVIEW',processing_status:'COMPLETED',why_used:profile.claims?.length?'Structured professional facts extracted from supplied content':'No structured facts extracted yet',rejection_reason:null,fetched_at:new Date().toISOString()
    },{onConflict:'contact_id,url'}).select('id').single())
    const sourceId=source.data.id
    const staleSources=payload.partial?{data:[]}:await write('Find superseded supplied profiles',await db.from('contact_sources').select('id,url').eq('contact_id',contact.id).eq('source_type','PROFESSIONAL_PROFILE').in('source_kind',['USER_SUPPLIED_PROFESSIONAL_SOURCE','MANUAL_SUPPLIED']).neq('url',sourceUrlFinal))
    for(const stale of staleSources.data||[]){
      for(const table of ['contact_claims','contact_positions','contact_education','contact_works','contact_themes','contact_jtbd','contact_problems']) await write('Clear superseded profile rows',await db.from(table).delete().eq('contact_id',contact.id).contains('source_ids',[stale.id]))
      await write('Mark superseded supplied profile',await db.from('contact_sources').update({status:'REJECTED',processing_status:'REJECTED',rejection_reason:'Superseded by a newer supplied professional profile.'}).eq('id',stale.id))
    }
    const sameSource=Boolean(previous.data?.content_hash&&hash&&previous.data.content_hash===hash&&previous.data?.extraction_json?.parser_version===PROFILE_PARSER_VERSION)
    // Saving a source again (new content or parser) replaces what it gave before, so rows never pile up.
    const needsReprocess=Boolean(previous.data&&!sameSource&&sourceId)
    if(needsReprocess){
      for(const table of ['contact_claims','contact_positions','contact_education','contact_works','contact_themes','contact_jtbd','contact_problems']) await write('Clear previous parsed rows',await db.from(table).delete().eq('contact_id',contact.id).contains('source_ids',[sourceId]))
    }
    if(previous.data?.status==='BLOCKED_AUTH'&&payload.raw) await write('Record supplied content transition',await db.from('contact_history').insert({contact_id:contact.id,entity_type:'contact_source',entity_id:sourceId,field_name:'status',old_value:{status:'BLOCKED_AUTH'},new_value:{status:'USED'},change_origin:'MANUAL',reason:'Profile content supplied for previously blocked professional URL',source_id:sourceId}))
    const rows=normalizeProfileRows(profile,contact.id,sourceId,safeDate)
    if(!sameSource){
      if(rows.claims.length) await write('Save profile claims',await db.from('contact_claims').insert(rows.claims))
      // Facts-only saves (LinkedIn activity) never feed persona, problems or JTBD: the page is mostly other people's posts.
      if(!payload.factsOnly){
      const persona=inferProfilePersona(profile,contact.id,sourceId)
      if(persona.length) await write('Save persona hypotheses',await db.from('contact_claims').insert(persona))
      const problems=inferProfileProblems(profile,contact.id,sourceId)
      if(problems.length){
        const existingProblems=await write('Read existing profile problems',await db.from('contact_problems').select('id,problem,source_ids').eq('contact_id',contact.id))
        const existingByProblem=new Map((existingProblems.data||[]).filter((row:any)=>row.problem).map((row:any)=>[String(row.problem).toLowerCase(),row]))
        const newProblems:any[]=[]
        for(const row of problems){const existing=existingByProblem.get(row.problem.toLowerCase()) as any;if(!existing){newProblems.push(row);continue}const sourceIds=Array.isArray(existing.source_ids)?existing.source_ids.filter(Boolean):[];if(!sourceIds.includes(sourceId)) await write('Update profile problem provenance',await db.from('contact_problems').update({source_ids:[...new Set([...sourceIds,sourceId])],context:row.context,attribution:row.attribution,technical_relevance:row.technical_relevance,svak_relevance:row.svak_relevance,confidence:row.confidence}).eq('id',existing.id))}
        if(newProblems.length) await write('Save profile problems',await db.from('contact_problems').insert(newProblems))
      }
      if(rows.positions.length) await write('Save career positions',await db.from('contact_positions').insert(rows.positions))
      if(rows.education.length) await write('Save education',await db.from('contact_education').insert(rows.education))
      if(rows.works.length) await write('Save professional work',await db.from('contact_works').insert(rows.works))
      if(rows.themes.length) await write('Save professional themes',await db.from('contact_themes').upsert(rows.themes,{onConflict:'contact_id,theme'}))
      const existingJtbd=await write('Read existing JTBD',await db.from('contact_jtbd').select('id,statement,source_ids,basis').eq('contact_id',contact.id))
      const existingByStatement=new Map((existingJtbd.data||[]).filter((row:any)=>row.statement).map((row:any)=>[String(row.statement).toLowerCase(),row]))
      const inferredJtbd=inferProfileJtbd(profile,contact.id,sourceId)
      const newJtbd:any[]=[]
      for(const row of inferredJtbd){
        const existing=existingByStatement.get(String(row.statement).toLowerCase()) as any
        if(!existing){newJtbd.push(row);continue}
        const sourceIds=Array.isArray(existing.source_ids)?existing.source_ids.filter(Boolean):[]
        if(!sourceIds.includes(sourceId)||existing.basis!=='ROLE_ONTOLOGY_V1 + SUPPLIED_PROFILE_CONTEXT') await write('Update inferred JTBD provenance',await db.from('contact_jtbd').update({basis:row.basis,evidence:row.evidence,confidence:row.confidence,provenance:row.provenance,svak_mapping:row.svak_mapping,discovery_question:row.discovery_question,source_ids:[...new Set([...sourceIds,sourceId])] }).eq('id',existing.id))
      }
      if(newJtbd.length) await write('Save inferred JTBD',await db.from('contact_jtbd').insert(newJtbd))
      }
    }
    const updates:any={}
    if(payload.name && payload.name!==contact.name) updates.display_name=payload.name
    if(profile.currentTitle) updates.title=profile.currentTitle
    if(profile.currentCompany&&!contact.function) updates.department=profile.currentCompany
    // Only a real LinkedIn link becomes the contact's profile link (not manual://… or #bio source keys).
    const link=payload.profileUrl||payload.url
    if(link&&/^https:\/\/(www\.)?linkedin\.com\/in\//.test(link)&&!String(link).includes('#')) updates.profile_url=link
    if(Object.keys(updates).length){for(const [field,value] of Object.entries(updates)){const oldValue=(contact as any)[field]||null;if(oldValue!==value) await write('Record profile history',await db.from('contact_history').insert({contact_id:contact.id,entity_type:'contact',entity_id:contact.id,field_name:field,old_value:{value:oldValue},new_value:{value},change_origin:'MANUAL',reason:'Accepted supplied professional profile',source_id:sourceId}))} await write('Save contact profile',await db.from('contacts').update(updates).eq('id',contact.id))}
    const queries=researchQueries(profile,payload.name||contact.name)
    if(payload.research){
      const existing=await write('Check queued research',await db.from('contact_research_runs').select('id').eq('contact_id',contact.id).eq('status','QUEUED').limit(1))
      if(!existing.data?.length) await write('Queue contact research',await db.from('contact_research_runs').insert({contact_id:contact.id,status:'QUEUED',queries_executed:0,sources_discovered:0,sources_inspected:0,sources_used:0,completeness_before:completenessScore,completeness_after:Math.min(100,completenessScore+(rows.claims.length?20:0))}))
    }
    void queries
    return { claims: rows.claims.length, positions: rows.positions.length, education: rows.education.length }
}
