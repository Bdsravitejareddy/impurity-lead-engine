// Saves a supplied professional profile (pasted, uploaded or typed) for one contact:
// the source, its claims, career, education, work, themes, persona, problems and JTBD,
// and the contact's title / profile link. Used by Contact 360 and the background
// clipboard queue. Throws with a readable message when a write fails.
import { inferEvidenceJtbd, inferProfileJtbd, inferProfilePersona, inferProfileProblems, PROFILE_PARSER_VERSION, researchQueries } from './contactIntelligence'
import { normalizeProfileRows, profileSourceKey } from './profilePersistence'

export const hashText = (value: string) => { let hash = 2166136261; for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619) } return (hash >>> 0).toString(16) }

export async function saveSuppliedProfile(db: any, contact: any, payload: any, completenessScore = 0): Promise<{ claims: number; positions: number; education: number }> {
  const write=async(label:string, result:any)=>{if(result?.error) throw new Error(`${label}: ${result.error.message||'Supabase request failed'}`); return result}
  const safeDate=(value:any)=>{if(!value)return null;const text=String(value).trim();if(/^\d{4}$/.test(text))return text+'-01-01';if(/^\d{4}[-/]\d{1,2}([-/]\d{1,2})?$/.test(text)){const parts=text.split(/[-\/]/).map(Number);return parts.length===2?`${parts[0]}-${String(parts[1]).padStart(2,'0')}-01`:`${parts[0]}-${String(parts[1]).padStart(2,'0')}-${String(parts[2]).padStart(2,'0')}`}return null}
    const profile=payload.profile
    const hash=payload.raw?hashText(payload.raw):null
    const sourceUrlFinal=profileSourceKey(contact.id,payload.url,payload.raw)
    const ROW_TABLES=['contact_claims','contact_positions','contact_education','contact_works','contact_themes','contact_jtbd','contact_problems']
    // Requests that don't depend on each other run together (each one is a round trip to the database).
    const [previous,staleSources,existingProblems,existingJtbd,savedWorks]=await Promise.all([
      db.from('contact_sources').select('id,status,content_hash,processing_status,extraction_json').eq('contact_id',contact.id).eq('url',sourceUrlFinal).maybeSingle().then((r:any)=>write('Check existing source',r)),
      // Earlier pasted profiles that a whole new profile replaces (ones already replaced are skipped).
      payload.partial?Promise.resolve({data:[]}):db.from('contact_sources').select('id,url').eq('contact_id',contact.id).eq('source_type','PROFESSIONAL_PROFILE').in('source_kind',['USER_SUPPLIED_PROFESSIONAL_SOURCE','MANUAL_SUPPLIED']).neq('url',sourceUrlFinal).neq('status','REJECTED').then((r:any)=>write('Find superseded supplied profiles',r)),
      payload.factsOnly?Promise.resolve({data:[]}):db.from('contact_problems').select('id,problem,source_ids').eq('contact_id',contact.id).then((r:any)=>write('Read existing profile problems',r)),
      payload.factsOnly?Promise.resolve({data:[]}):db.from('contact_jtbd').select('id,statement,source_ids,basis').eq('contact_id',contact.id).then((r:any)=>write('Read existing JTBD',r)),
      // Their papers and patents (already saved from other sources): what they actually work on.
      payload.factsOnly?Promise.resolve({data:[]}):db.from('contact_works').select('title,topic,technical_themes,work_type,work_date,source_ids').eq('contact_id',contact.id).then((r:any)=>r?.error?{data:[]}:r),
    ])
    // Marked PROCESSING until every row is written, so a save cut short (tab closed) is redone in full next time.
    const source=await write('Save supplied source',await db.from('contact_sources').upsert({
      contact_id:contact.id,url:sourceUrlFinal,title:payload.filename?('Supplied professional profile — '+payload.filename):'Supplied professional profile',publisher:'User supplied',source_type:'PROFESSIONAL_PROFILE',source_kind:'USER_SUPPLIED_PROFESSIONAL_SOURCE',source_description:payload.filename?('Supplied file: '+payload.filename):'Pasted or manually entered professional profile',raw_content:payload.raw||null,extraction_json:{...profile,parser_version:PROFILE_PARSER_VERSION},content_hash:hash,status:profile.claims?.length?'USED':'PENDING_REVIEW',processing_status:'PROCESSING',why_used:profile.claims?.length?'Structured professional facts extracted from supplied content':'No structured facts extracted yet',rejection_reason:null,fetched_at:new Date().toISOString()
    },{onConflict:'contact_id,url'}).select('id').single())
    const sourceId=source.data.id
    const sameSource=Boolean(previous.data?.content_hash&&hash&&previous.data.content_hash===hash&&previous.data?.extraction_json?.parser_version===PROFILE_PARSER_VERSION&&previous.data?.processing_status==='COMPLETED')
    // Saving a source again (new content or parser) replaces what it gave before, so rows never pile up.
    const needsReprocess=Boolean(previous.data&&!sameSource&&sourceId)
    await Promise.all([
      ...(staleSources.data||[]).flatMap((stale:any)=>[
        ...ROW_TABLES.map(table=>db.from(table).delete().eq('contact_id',contact.id).contains('source_ids',[stale.id]).then((r:any)=>write('Clear superseded profile rows',r))),
        db.from('contact_sources').update({status:'REJECTED',processing_status:'REJECTED',rejection_reason:'Superseded by a newer supplied professional profile.'}).eq('id',stale.id).then((r:any)=>write('Mark superseded supplied profile',r)),
      ]),
      ...(needsReprocess?ROW_TABLES.map(table=>db.from(table).delete().eq('contact_id',contact.id).contains('source_ids',[sourceId]).then((r:any)=>write('Clear previous parsed rows',r))):[]),
    ])
    const rows=normalizeProfileRows(profile,contact.id,sourceId,safeDate)
    const writes:Promise<any>[]=[]
    const run=(label:string,q:any)=>writes.push(Promise.resolve(q).then((r:any)=>write(label,r)))
    if(previous.data?.status==='BLOCKED_AUTH'&&payload.raw) run('Record supplied content transition',db.from('contact_history').insert({contact_id:contact.id,entity_type:'contact_source',entity_id:sourceId,field_name:'status',old_value:{status:'BLOCKED_AUTH'},new_value:{status:'USED'},change_origin:'MANUAL',reason:'Profile content supplied for previously blocked professional URL',source_id:sourceId}))
    if(!sameSource){
      // Facts-only saves (LinkedIn activity) never feed persona, problems or JTBD: the page is mostly other people's posts.
      const persona=payload.factsOnly?[]:inferProfilePersona(profile,contact.id,sourceId)
      if(rows.claims.length||persona.length) run('Save profile claims',db.from('contact_claims').insert([...rows.claims,...persona]))
      if(rows.positions.length) run('Save career positions',db.from('contact_positions').insert(rows.positions))
      if(rows.education.length) run('Save education',db.from('contact_education').insert(rows.education))
      if(rows.works.length) run('Save professional work',db.from('contact_works').insert(rows.works))
      if(rows.themes.length) run('Save professional themes',db.from('contact_themes').upsert(rows.themes,{onConflict:'contact_id,theme'}))
      if(!payload.factsOnly){
        // Specific to them: topics of their own papers, patents, headline and About (cited), then role-based ones.
        const year=(d:any)=>String(d||'').slice(0,4)
        const evidence=[
          ...((savedWorks?.data||[]) as any[]).map(w=>({text:[w.title,w.topic,...(Array.isArray(w.technical_themes)?w.technical_themes:[])].filter(Boolean).join(' '),label:`${w.work_type?String(w.work_type).toLowerCase()+' ':''}"${String(w.title||'').slice(0,120)}"${year(w.work_date)?' ('+year(w.work_date)+')':''}`,sourceIds:w.source_ids||[]})),
          ...(rows.works||[]).map((w:any)=>({text:[w.title,w.topic].filter(Boolean).join(' '),label:`"${String(w.title||'').slice(0,120)}"`,sourceIds:[sourceId]})),
          ...(profile.headline?[{text:profile.headline,label:'their headline',sourceIds:[sourceId]}]:[]),
          ...(profile.about?[{text:profile.about,label:'their About',sourceIds:[sourceId]}]:[]),
          ...(profile.positions||[]).filter((p:any)=>p.description).map((p:any)=>({text:p.description,label:`their ${p.title} role`,sourceIds:[sourceId]})),
        ]
        const specific=inferEvidenceJtbd(evidence,contact.id,sourceId)
        const problems=[...specific.problems,...inferProfileProblems(profile,contact.id,sourceId)]
        const existingByProblem=new Map((existingProblems.data||[]).filter((row:any)=>row.problem).map((row:any)=>[String(row.problem).toLowerCase(),row]))
        const newProblems:any[]=[]
        for(const row of problems){const existing=existingByProblem.get(row.problem.toLowerCase()) as any;if(!existing){newProblems.push(row);continue}const sourceIds=Array.isArray(existing.source_ids)?existing.source_ids.filter(Boolean):[];if(!sourceIds.includes(sourceId)) run('Update profile problem provenance',db.from('contact_problems').update({source_ids:[...new Set([...sourceIds,sourceId])],context:row.context,attribution:row.attribution,technical_relevance:row.technical_relevance,svak_relevance:row.svak_relevance,confidence:row.confidence}).eq('id',existing.id))}
        if(newProblems.length) run('Save profile problems',db.from('contact_problems').insert(newProblems))
        const existingByStatement=new Map((existingJtbd.data||[]).filter((row:any)=>row.statement).map((row:any)=>[String(row.statement).toLowerCase(),row]))
        const newJtbd:any[]=[]
        for(const row of [...specific.jtbd,...inferProfileJtbd(profile,contact.id,sourceId)]){
          const existing=existingByStatement.get(String(row.statement).toLowerCase()) as any
          if(!existing){newJtbd.push(row);continue}
          const sourceIds=Array.isArray(existing.source_ids)?existing.source_ids.filter(Boolean):[]
          if(!sourceIds.includes(sourceId)||existing.basis!=='ROLE_ONTOLOGY_V1 + SUPPLIED_PROFILE_CONTEXT') run('Update inferred JTBD provenance',db.from('contact_jtbd').update({basis:row.basis,evidence:row.evidence,confidence:row.confidence,provenance:row.provenance,svak_mapping:row.svak_mapping,discovery_question:row.discovery_question,source_ids:[...new Set([...sourceIds,sourceId])] }).eq('id',existing.id))
        }
        if(newJtbd.length) run('Save inferred JTBD',db.from('contact_jtbd').insert(newJtbd))
      }
    }
    const updates:any={}
    if(payload.name && payload.name!==contact.name) updates.display_name=payload.name
    if(profile.currentTitle) updates.title=profile.currentTitle
    if(profile.currentCompany&&!contact.function) updates.department=profile.currentCompany
    // Only a real LinkedIn link becomes the contact's profile link (not manual://… or #bio source keys).
    const link=payload.profileUrl||payload.url
    if(link&&/^https:\/\/(www\.)?linkedin\.com\/in\//.test(link)&&!String(link).includes('#')) updates.profile_url=link
    if(Object.keys(updates).length){
      const history=Object.entries(updates).filter(([field,value])=>((contact as any)[field]||null)!==value).map(([field,value])=>({contact_id:contact.id,entity_type:'contact',entity_id:contact.id,field_name:field,old_value:{value:(contact as any)[field]||null},new_value:{value},change_origin:'MANUAL',reason:'Accepted supplied professional profile',source_id:sourceId}))
      if(history.length) run('Record profile history',db.from('contact_history').insert(history))
      run('Save contact profile',db.from('contacts').update(updates).eq('id',contact.id))
    }
    await Promise.all(writes)
    // Every row is written: the source is complete.
    await write('Finish supplied source',await db.from('contact_sources').update({processing_status:'COMPLETED'}).eq('id',sourceId))
    const queries=researchQueries(profile,payload.name||contact.name)
    if(payload.research){
      const existing=await write('Check queued research',await db.from('contact_research_runs').select('id').eq('contact_id',contact.id).eq('status','QUEUED').limit(1))
      if(!existing.data?.length) await write('Queue contact research',await db.from('contact_research_runs').insert({contact_id:contact.id,status:'QUEUED',queries_executed:0,sources_discovered:0,sources_inspected:0,sources_used:0,completeness_before:completenessScore,completeness_after:Math.min(100,completenessScore+(rows.claims.length?20:0))}))
    }
    void queries
    return { claims: rows.claims.length, positions: rows.positions.length, education: rows.education.length }
}
