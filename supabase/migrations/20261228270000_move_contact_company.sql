-- A person who moved to another company is moved there, not hidden.
--
-- Before: approving "has left the company" (Instinct flag, Bright Data flag) or
-- "person at another firm" (data fix) hid the person, so a contact who moved to
-- another pharma company was lost. Now, when the new company is known, approval
-- moves them under it (creating the company if we don't have it), keeps the old
-- company in their history and drops links to the old company's opportunities.
-- With no new company it still hides them, as before.

-- Mirrors impurity_leads.normalize.normalize_company_name (companies.normalized_name).
create or replace function public.company_name_key(p text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := trim(regexp_replace(regexp_replace(lower(coalesce(p, '')), '[.''’]', '', 'g'), '[\W_]+', ' ', 'g'));
  s text;
  suffix constant text := '\s+(incorporated|inc|limited|ltd|llc|llp|lp|plc|corporation|corp|co|ag|gmbh|kg|sa|nv|bv|se|kk|pvt|private|spa|srl|ab|a s|holdings|holding|usa|us|pharmaceuticals|pharmaceutical|pharma|pharms|pharm|inds|industries|labs|laboratories|hlthcare|healthcare|intl|international|therap|therapeutics|sciences|lifesciences|generics|company)$';
begin
  loop
    s := regexp_replace(v, suffix, '');
    exit when s = v;
    v := s;
  end loop;
  return v;
end $$;

create or replace function public.move_contact_to_company(p_contact uuid, p_company text, p_domain text, p_title text,
                                                          p_reason text, p_by text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  ct contacts;
  key text := company_name_key(p_company);
  dom text := nullif(regexp_replace(lower(trim(coalesce(p_domain, ''))), '^(https?://)?(www\.)?([^/]+).*$', '\3'), '');
  target uuid;
  created boolean := false;
  old_name text;
  dropped integer;
  dup uuid;
begin
  select * into ct from contacts where id = p_contact for update;
  if ct.id is null then raise exception 'That contact no longer exists' using errcode = '22023'; end if;
  if key = '' then raise exception 'the new company name is empty' using errcode = '22023'; end if;
  if dom is not null and dom !~ '^[a-z0-9.-]+\.[a-z]{2,}$' then dom := null; end if;
  if dom is not null then
    select coalesce(merged_into_company_id, id) into target from companies where lower(domain) = dom order by merged_into_company_id nulls first limit 1;
  end if;
  if target is null then
    select coalesce(merged_into_company_id, id) into target from companies where normalized_name = key limit 1;
  end if;
  if target is null then
    insert into companies (id, normalized_name, legal_name, domain, domain_source)
    values (gen_random_uuid(), key, left(trim(p_company), 200),
            case when dom is not null and not exists (select 1 from companies where lower(domain) = dom) then dom end,
            case when dom is not null and not exists (select 1 from companies where lower(domain) = dom) then 'AGENT' end)
    on conflict (normalized_name) do nothing
    returning id into target;
    created := target is not null;
    if target is null then select coalesce(merged_into_company_id, id) into target from companies where normalized_name = key; end if;
  end if;
  if target = ct.company_id then
    return jsonb_build_object('moved', false, 'company_id', target, 'note', 'already at that company');
  end if;
  select coalesce(legal_name, normalized_name) into old_name from companies where id = ct.company_id;
  -- Already have them at the new company (same name): fold this record into that one.
  select id into dup from contacts where company_id = target and normalized_name = ct.normalized_name and id <> ct.id
   order by hidden_reason nulls first limit 1;
  if dup is not null then
    delete from opportunity_contacts where contact_id = ct.id;
    update contacts set merged_into_contact_id = dup, hidden_reason = coalesce(hidden_reason, 'merged') where id = ct.id;
    insert into contact_history (contact_id, entity_type, entity_id, field_name, old_value, new_value, change_origin, reason)
    values (ct.id, 'contact', ct.id, 'merged_into_contact_id', null, to_jsonb(dup), 'MANUAL',
            left(coalesce(p_by, 'team') || ': moved to ' || trim(p_company) || ', where they were already listed', 500));
    return jsonb_build_object('moved', true, 'company_id', target, 'merged_into_contact_id', dup);
  end if;
  delete from opportunity_contacts oc using opportunities o
   where oc.contact_id = ct.id and o.id = oc.opportunity_id and o.company_id is distinct from target;
  get diagnostics dropped = row_count;
  update contacts set company_id = target, title = coalesce(nullif(trim(coalesce(p_title, '')), ''), title), last_verified_at = now()
   where id = ct.id;
  insert into contact_history (contact_id, entity_type, entity_id, field_name, old_value, new_value, change_origin, reason)
  values (ct.id, 'contact', ct.id, 'company_id',
          jsonb_build_object('company_id', ct.company_id, 'name', old_name, 'title', ct.title),
          jsonb_build_object('company_id', target, 'name', trim(p_company), 'created', created),
          'MANUAL', left(coalesce(p_by, 'team') || ': moved to ' || trim(p_company) || coalesce('. ' || p_reason, ''), 500));
  return jsonb_build_object('moved', true, 'company_id', target, 'company_created', created, 'opportunity_links_dropped', dropped);
end $$;
revoke all on function public.move_contact_to_company(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.move_contact_to_company(uuid, text, text, text, text, text) to service_role;

-- Data fixes: "person at another firm" moves them when a company is given
-- (proposed_value; the reviewer can type it), otherwise hides them as before.
create or replace function public.apply_data_issue(p_id uuid, p_by text, p_status text default 'FIXED') returns jsonb
language plpgsql security definer set search_path = public as $$
declare d data_issues; dom text; moved jsonb;
begin
  select * into d from data_issues where id = p_id for update;
  if d.id is null or d.status not in ('OPEN', 'PROPOSED') then raise exception 'issue not found or already resolved' using errcode = '22023'; end if;
  case d.kind
    when 'COMPANY_NAME' then
      update companies set legal_name = d.proposed_value where id = d.company_id;
    when 'COMPANY_DOMAIN' then
      update companies set domain = nullif(d.proposed_value, ''), domain_source = case when nullif(d.proposed_value, '') is null then null else 'AGENT' end,
                           domain_checked_at = case when nullif(d.proposed_value, '') is null then null else now() end
       where id = d.company_id;
    when 'COMPANY_COUNTRY' then
      update companies set country = d.proposed_value where id = d.company_id;
    when 'DUPLICATE_COMPANY' then
      update companies set merged_into_company_id = coalesce((select merged_into_company_id from companies where id = d.other_company_id), d.other_company_id),
                           merge_reason = 'data_issue', merged_at = now()
       where id = d.company_id and id <> d.other_company_id;
    when 'CONTACT_WRONG_COMPANY' then
      if d.other_company_id is not null then
        moved := move_contact_to_company(d.contact_id, (select coalesce(legal_name, normalized_name) from companies where id = d.other_company_id),
                                         (select domain from companies where id = d.other_company_id), null, d.detail, p_by);
      elsif nullif(trim(coalesce(d.proposed_value, '')), '') is not null then
        -- The company's own website among the evidence helps find or create it.
        select u into dom from jsonb_array_elements_text(d.evidence_urls) u
         where u !~* 'linkedin\.com|google\.|orcid\.org|wikipedia\.org|bloomberg\.com|crunchbase\.com|zoominfo\.com|x\.com|twitter\.com|facebook\.com'
         limit 1;
        moved := move_contact_to_company(d.contact_id, d.proposed_value, dom, null, d.detail, p_by);
      else
        update contacts set hidden_reason = 'wrong_company' where id = d.contact_id and hidden_reason is null;
      end if;
    when 'CONTACT_EMAIL' then
      update contacts set primary_email = nullif(lower(d.proposed_value), ''),
                          email_status = case when nullif(d.proposed_value, '') is null then 'ROLE_ONLY' else 'VERIFIED_PUBLIC' end
       where id = d.contact_id;
    else
      null;  -- OTHER: a note for the team; resolving it changes no data.
  end case;
  update data_issues set status = p_status, resolved_at = now(), resolved_by = p_by, updated_at = now() where id = p_id;
  return jsonb_build_object('status', p_status, 'kind', d.kind) || coalesce(jsonb_build_object('moved', moved), '{}'::jsonb);
end $$;
revoke all on function public.apply_data_issue(uuid, text, text) from public, anon, authenticated;
grant execute on function public.apply_data_issue(uuid, text, text) to service_role;

-- Research flags: "has left the company" with new_company moves them.
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'review_agent_submission_v1' and pronamespace = 'public'::regnamespace) then
    alter function public.review_agent_submission(uuid, boolean, text) rename to review_agent_submission_v1;
  end if;
  if not exists (select 1 from pg_proc where proname = 'agent_profile_skip_v1' and pronamespace = 'public'::regnamespace) then
    alter function public.agent_profile_skip(jsonb) rename to agent_profile_skip_v1;
  end if;
end $$;
revoke all on function public.review_agent_submission_v1(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.agent_profile_skip_v1(jsonb) from public, anon, authenticated;

create or replace function public.review_agent_submission(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s agent_submissions;
  who text := coalesce(auth.jwt() ->> 'email', 'team');
  moved jsonb;
begin
  if not coalesce(is_team_member(), false) then raise exception 'Only team members can review agent submissions' using errcode = '42501'; end if;
  select * into s from agent_submissions where id = p_id for update;
  if s.id is null or s.status <> 'PENDING' then raise exception 'Submission not found or already reviewed' using errcode = '22023'; end if;
  if not (p_approve and s.kind = 'PROFILE' and s.payload ->> 'flag' = 'LEFT_COMPANY'
          and nullif(trim(coalesce(s.payload ->> 'new_company', '')), '') is not null) then
    return review_agent_submission_v1(p_id, p_approve, p_note);
  end if;
  moved := move_contact_to_company(s.contact_id, s.payload ->> 'new_company', s.payload ->> 'new_company_domain',
                                   s.payload ->> 'new_title', s.payload ->> 'reason',
                                   case when s.payload ->> 'source' = 'BRIGHT_DATA' then 'Bright Data' else 'Instinct' end);
  update agent_submissions set status = 'APPROVED', review_note = p_note, reviewed_by = who, reviewed_at = now(),
         payload = payload || jsonb_build_object('changed', jsonb_build_object('moved_to', s.payload ->> 'new_company'), 'result', moved)
   where id = p_id;
  return jsonb_build_object('status', 'APPROVED', 'contact_id', s.contact_id, 'moved', moved);
end $$;
revoke all on function public.review_agent_submission(uuid, boolean, text) from public;
grant execute on function public.review_agent_submission(uuid, boolean, text) to anon, authenticated;

-- agent_profile_skip also takes new_company / new_company_domain / new_title for LEFT_COMPANY.
create or replace function public.agent_profile_skip(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r jsonb := agent_profile_skip_v1(p);
  extra jsonb := jsonb_strip_nulls(jsonb_build_object(
    'new_company', nullif(left(trim(coalesce(p ->> 'new_company', '')), 200), ''),
    'new_company_domain', nullif(left(trim(coalesce(p ->> 'new_company_domain', '')), 200), ''),
    'new_title', nullif(left(trim(coalesce(p ->> 'new_title', '')), 120), '')));
begin
  if r ? 'submission_id' and upper(coalesce(p ->> 'outcome', '')) = 'LEFT_COMPANY' and extra <> '{}'::jsonb then
    update agent_submissions set payload = payload || extra where id = (r ->> 'submission_id')::uuid;
  end if;
  return r;
end $$;
revoke all on function public.agent_profile_skip(jsonb) from public;
grant execute on function public.agent_profile_skip(jsonb) to anon, authenticated;

-- The pending Bright Data move flags carry the new company in their reason text.
update agent_submissions
   set payload = payload || jsonb_build_object('new_company', substring(payload ->> 'reason' from 'lists current company: (.+?)\. We have:'))
 where status = 'PENDING' and kind = 'PROFILE' and payload ->> 'flag' = 'LEFT_COMPANY' and payload ->> 'source' = 'BRIGHT_DATA'
   and payload ->> 'new_company' is null and substring(payload ->> 'reason' from 'lists current company: (.+?)\. We have:') is not null;
