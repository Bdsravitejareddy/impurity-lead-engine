-- Instinct feedback on the job list: page through it (total/offset/has_more),
-- match known people by id and name key, and see a company domain (stored, or
-- the most common work-email domain of its contacts, flagged unconfirmed).
-- Approving a person may also fill the company's blank domain and country.
drop function if exists public.agent_jobs(integer);
create or replace function public.agent_jobs(p_limit integer default 25, p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb; total integer; lim integer := least(greatest(coalesce(p_limit, 25), 1), 100); off integer := greatest(coalesce(p_offset, 0), 0);
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, c.id as company_id,
           coalesce(c.legal_name, c.normalized_name) as company,
           coalesce(c.domain, (select split_part(ct.primary_email, '@', 2) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                                and split_part(ct.primary_email, '@', 2) !~* '(gmail|yahoo|hotmail|outlook)\.' group by 1 order by count(*) desc limit 1)) as domain,
           c.domain is null as domain_unconfirmed, c.country,
           m.canonical_name as molecule, o.score, o.priority, o.rationale,
           o.likely_need_type as likely_needs, o.decision_maker_role as target_roles, o.last_signal_at,
           (select coalesce(jsonb_agg(jsonb_build_object('contact_id', ct.id, 'name', ct.display_name, 'name_key', ct.normalized_name,
                     'title', ct.title, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
                     'linkedin', ct.profile_url)), '[]'::jsonb)
              from contacts ct where ct.company_id = c.id
               and ct.merged_into_contact_id is null and ct.hidden_reason is null) as known_contacts,
           (select coalesce(jsonb_agg(s.person_name), '[]'::jsonb) from agent_submissions s
             where s.company_id = c.id and s.kind = 'CONTACT' and s.status = 'PENDING') as already_submitted,
           (select coalesce(jsonb_agg(jsonb_build_object('job_id', t.id, 'missing', t.missing_dimension,
                     'intent', t.search_intent)), '[]'::jsonb)
              from targeted_research_jobs t where t.opportunity_id = o.id and t.status in ('QUEUED','RUNNING')) as open_research
      from opportunities o
      join companies c0 on c0.id = o.company_id
      join companies c on c.id = coalesce(c0.merged_into_company_id, c0.id)
      join molecules m on m.id = o.molecule_id
     where o.priority in ('HOT','HIGH') and o.status <> 'dismissed'
     order by (select count(*) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                 and ct.merged_into_contact_id is null and ct.hidden_reason is null),
              o.score desc, o.last_signal_at desc nulls last
     limit lim offset off) j;
  select count(*) into total from opportunities o where o.priority in ('HOT','HIGH') and o.status <> 'dismissed';
  out := jsonb_build_object('total', total, 'offset', off, 'limit', lim, 'has_more', off + jsonb_array_length(out) < total, 'jobs', out);
  insert into agent_activity (key_id, action, detail) values (kid, 'jobs', jsonb_build_object('count', jsonb_array_length(out -> 'jobs'), 'offset', off));
  return out;
end $$;

revoke all on function public.agent_jobs(integer, integer) from public;
grant execute on function public.agent_jobs(integer, integer) to anon, authenticated;

create or replace function public.review_agent_submission(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s agent_submissions;
  p jsonb;
  cid uuid;
  v_url text;
  who text := auth.jwt() ->> 'email';
begin
  if not coalesce(is_team_member(), false) then raise exception 'Only team members can review agent submissions' using errcode = '42501'; end if;
  select * into s from agent_submissions where id = p_id for update;
  if s.id is null or s.status <> 'PENDING' then raise exception 'Submission not found or already reviewed' using errcode = '22023'; end if;
  p := s.payload;
  if not p_approve then
    update agent_submissions set status = 'REJECTED', review_note = p_note, reviewed_by = who, reviewed_at = now() where id = p_id;
    return jsonb_build_object('status', 'REJECTED');
  end if;

  if s.kind = 'CONTACT' then
    select coalesce(merged_into_contact_id, id) into cid from contacts
     where company_id = s.company_id and normalized_name = agent_person_key(s.person_name)
     order by merged_into_contact_id nulls first limit 1;
    if cid is null then
      insert into contacts (id, company_id, normalized_name, display_name, title, department, profile_url, primary_email,
                            email_status, role_fit_score, contact_confidence, last_verified_at, identity_reason)
      values (gen_random_uuid(), s.company_id, agent_person_key(s.person_name), s.person_name, left(p ->> 'title', 120),
              nullif(p ->> 'department', ''), nullif(p ->> 'linkedin_url', ''), nullif(lower(p ->> 'email'), ''),
              case when nullif(p ->> 'email_source_url', '') is not null then 'VERIFIED_PUBLIC' else 'PATTERN_CONFIRMED' end,
              70, 0.7, now(), 'Found by Instinct, approved by ' || coalesce(who, 'team'))
      returning id into cid;
    else
      update contacts set title = coalesce(title, left(p ->> 'title', 120)),
                          profile_url = coalesce(profile_url, nullif(p ->> 'linkedin_url', '')),
                          primary_email = coalesce(primary_email, nullif(lower(p ->> 'email'), '')),
                          last_verified_at = now()
       where id = cid;
    end if;
    for v_url in select jsonb_array_elements_text(coalesce(p -> 'evidence_urls', '[]'::jsonb)) loop
      insert into contact_sources (contact_id, url, source_type, status, why_used)
      values (cid, v_url, 'AGENT_RESEARCH', 'USED', left(p ->> 'reason', 500))
      on conflict (contact_id, url) do nothing;
    end loop;
    if coalesce(p ->> 'reason', p ->> 'technical_context', '') <> '' then
      insert into contact_notes (contact_id, note_type, content, opportunity_id, metadata_json)
      values (cid, 'AGENT_RESEARCH', concat_ws(E'\n\n', p ->> 'reason', p ->> 'technical_context'), s.opportunity_id,
              jsonb_build_object('submission_id', s.id, 'approved_by', who));
    end if;
    -- The agent may supply the company's website and country; they fill blanks only.
    update companies set domain = coalesce(domain, nullif(lower(regexp_replace(p ->> 'company_domain', '^(https?://)?(www\.)?([^/]+).*$', '\3')), '')),
                         country = coalesce(country, nullif(p ->> 'company_country', ''))
     where id = s.company_id;
    insert into contact_history (contact_id, entity_type, entity_id, field_name, new_value, change_origin, reason)
    values (cid, 'contact', cid, 'agent_submission', jsonb_build_object('submission_id', s.id), 'MANUAL', 'Approved Instinct research');
    update agent_submissions set status = 'APPROVED', contact_id = cid, review_note = p_note, reviewed_by = who, reviewed_at = now() where id = p_id;
    -- Drafts written against this pending person now point at the real contact.
    update agent_submissions set contact_id = cid where kind = 'DRAFT' and contact_id is null and payload ->> 'contact_submission_id' = s.id::text;
  else
    cid := s.contact_id;
    if cid is null then raise exception 'Approve the contact this draft is for first' using errcode = '22023'; end if;
    insert into contact_notes (contact_id, note_type, content, opportunity_id, metadata_json)
    values (cid, 'OUTREACH_DRAFT', concat_ws(E'\n\n', p ->> 'subject', p ->> 'body'), s.opportunity_id,
            jsonb_build_object('submission_id', s.id, 'channel', p ->> 'channel', 'approved_by', who));
    update agent_submissions set status = 'APPROVED', review_note = p_note, reviewed_by = who, reviewed_at = now() where id = p_id;
  end if;
  return jsonb_build_object('status', 'APPROVED', 'contact_id', cid);
end $$;
