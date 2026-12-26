-- Instinct completes the profiles of people already in the dashboard (job
-- title, LinkedIn, published email, full name) while it keeps adding new
-- people. Updates wait for a team member's approval, which shows old -> new.
-- The ledger lists every profile Instinct completed or added.

alter table public.agent_submissions drop constraint if exists agent_submissions_kind_check;
alter table public.agent_submissions add constraint agent_submissions_kind_check check (kind in ('CONTACT', 'DRAFT', 'PROFILE'));

-- What a known person's profile still lacks. A name that is only initials
-- ("A. Lux") needs the full name.
create or replace function public.agent_profile_needs(p_title text, p_linkedin text, p_email text, p_name text)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[
    case when coalesce(trim(p_title), '') = '' then 'title' end,
    case when coalesce(trim(p_linkedin), '') = '' then 'linkedin' end,
    case when coalesce(trim(p_email), '') = '' then 'email' end,
    case when coalesce(p_name, '') ~ '^\s*(\w\.?\s+)+\S+\s*$' then 'full_name' end
  ], null)
$$;

-- agent_submit_profile {"p": {"contact_id", "title"?, "department"?, "linkedin_url"?, "email"?,
--   "email_source_url"?, "full_name"?, "evidence_urls": [...], "reason"?}}
create or replace function public.agent_submit_profile(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  ct contacts;
  email text := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  linkedin text := nullif(trim(coalesce(p ->> 'linkedin_url', '')), '');
  full_name text := nullif(trim(coalesce(p ->> 'full_name', '')), '');
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  pending uuid;
  sid uuid;
  current jsonb;
begin
  perform agent_check_quota(kid);
  select * into ct from contacts where id = nullif(p ->> 'contact_id', '')::uuid;
  if ct.id is null then raise exception 'contact_id must be a known_contacts entry from agent_jobs' using errcode = '22023'; end if;
  if ct.merged_into_contact_id is not null then select * into ct from contacts where id = ct.merged_into_contact_id; end if;
  if ct.hidden_reason is not null then raise exception 'that contact was removed (%); do not update it', ct.hidden_reason using errcode = '22023'; end if;
  if coalesce(nullif(p ->> 'title', ''), linkedin, email, full_name, nullif(p ->> 'department', '')) is null then
    raise exception 'give at least one of title, department, linkedin_url, email, full_name' using errcode = '22023';
  end if;
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'evidence_urls must be a non-empty list of http(s) links' using errcode = '22023';
  end if;
  if email is not null and email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'email is not valid' using errcode = '22023'; end if;
  if linkedin is not null and linkedin !~* '^https?://([a-z]{2,3}\.)?(www\.)?linkedin\.com/in/' then
    raise exception 'linkedin_url must be a linkedin.com/in/ profile link' using errcode = '22023';
  end if;
  -- A full name must keep the surname: "A. Lux" -> "Alberto Lux", not someone else.
  if full_name is not null and split_part(agent_person_key(full_name), ' ', -1) <> split_part(agent_person_key(ct.display_name), ' ', -1) then
    raise exception 'full_name must keep the surname of %', ct.display_name using errcode = '22023';
  end if;
  current := jsonb_build_object('name', ct.display_name, 'title', ct.title, 'department', ct.department,
                                'linkedin_url', ct.profile_url, 'email', ct.primary_email);
  select id into pending from agent_submissions where kind = 'PROFILE' and status = 'PENDING' and contact_id = ct.id limit 1;
  if pending is not null then
    update agent_submissions
       set payload = payload || (p - 'evidence_urls') || jsonb_build_object('current', current,
             'evidence_urls', (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
                                 from jsonb_array_elements_text(coalesce(payload -> 'evidence_urls', '[]'::jsonb) || urls) u)),
           key_id = kid, created_at = now()
     where id = pending returning id into sid;
  else
    insert into agent_submissions (key_id, kind, company_id, contact_id, person_name, payload)
    values (kid, 'PROFILE', ct.company_id, ct.id, coalesce(full_name, ct.display_name), p || jsonb_build_object('current', current))
    returning id into sid;
  end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_profile', jsonb_build_object('submission_id', sid, 'contact_id', ct.id));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING', 'current', current);
end $$;
revoke all on function public.agent_submit_profile(jsonb) from public;
grant execute on function public.agent_submit_profile(jsonb) to anon, authenticated;

-- Approval: the existing logic for people and drafts, plus profile updates.
alter function public.review_agent_submission(uuid, boolean, text) rename to review_agent_submission_base;
revoke all on function public.review_agent_submission_base(uuid, boolean, text) from public, anon, authenticated;

create or replace function public.review_agent_submission(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s agent_submissions;
  p jsonb;
  ct contacts;
  v_url text;
  who text := auth.jwt() ->> 'email';
  new_title text;
  new_email text;
  verified boolean;
  changed jsonb := '{}'::jsonb;
begin
  if not coalesce(is_team_member(), false) then raise exception 'Only team members can review agent submissions' using errcode = '42501'; end if;
  select * into s from agent_submissions where id = p_id for update;
  if s.id is null or s.status <> 'PENDING' then raise exception 'Submission not found or already reviewed' using errcode = '22023'; end if;
  if s.kind <> 'PROFILE' then return review_agent_submission_base(p_id, p_approve, p_note); end if;
  if not p_approve then
    update agent_submissions set status = 'REJECTED', review_note = p_note, reviewed_by = who, reviewed_at = now() where id = p_id;
    return jsonb_build_object('status', 'REJECTED');
  end if;
  p := s.payload;
  select * into ct from contacts where id = s.contact_id;
  if ct.id is null then raise exception 'That contact no longer exists' using errcode = '22023'; end if;
  new_title := nullif(left(trim(coalesce(p ->> 'title', '')), 120), '');
  new_email := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  verified := nullif(p ->> 'email_source_url', '') is not null;
  -- The reviewer saw old -> new, so an approved title replaces the old one.
  -- A published email replaces a guessed one; a guessed one only fills a blank.
  if new_title is not null and new_title is distinct from ct.title then changed := changed || jsonb_build_object('title', jsonb_build_array(ct.title, new_title)); end if;
  if nullif(p ->> 'linkedin_url', '') is not null and (p ->> 'linkedin_url') is distinct from ct.profile_url then changed := changed || jsonb_build_object('linkedin_url', jsonb_build_array(ct.profile_url, p ->> 'linkedin_url')); end if;
  if new_email is not null and new_email is distinct from ct.primary_email and (verified or ct.primary_email is null) then changed := changed || jsonb_build_object('email', jsonb_build_array(ct.primary_email, new_email)); end if;
  if nullif(p ->> 'full_name', '') is not null and (p ->> 'full_name') is distinct from ct.display_name then changed := changed || jsonb_build_object('name', jsonb_build_array(ct.display_name, p ->> 'full_name')); end if;
  update contacts set
      title = coalesce(new_title, title),
      department = coalesce(nullif(p ->> 'department', ''), department),
      profile_url = coalesce(nullif(p ->> 'linkedin_url', ''), profile_url),
      primary_email = case when new_email is not null and (verified or primary_email is null) then new_email else primary_email end,
      email_status = case when new_email is not null and verified then 'VERIFIED_PUBLIC' else email_status end,
      display_name = coalesce(nullif(p ->> 'full_name', ''), display_name),
      last_verified_at = now()
   where id = ct.id;
  for v_url in select jsonb_array_elements_text(coalesce(p -> 'evidence_urls', '[]'::jsonb)) loop
    insert into contact_sources (contact_id, url, source_type, status, why_used)
    values (ct.id, v_url, 'AGENT_RESEARCH', 'USED', left(coalesce(p ->> 'reason', 'Profile completed by Instinct'), 500))
    on conflict (contact_id, url) do nothing;
  end loop;
  if coalesce(p ->> 'reason', '') <> '' then
    insert into contact_notes (contact_id, note_type, content, metadata_json)
    values (ct.id, 'AGENT_RESEARCH', p ->> 'reason', jsonb_build_object('submission_id', s.id, 'approved_by', who));
  end if;
  insert into contact_history (contact_id, entity_type, entity_id, field_name, old_value, new_value, change_origin, reason)
  values (ct.id, 'contact', ct.id, 'agent_profile', p -> 'current', changed, 'MANUAL', 'Approved Instinct profile update');
  update agent_submissions set status = 'APPROVED', review_note = p_note, reviewed_by = who, reviewed_at = now(),
         payload = payload || jsonb_build_object('changed', changed) where id = p_id;
  return jsonb_build_object('status', 'APPROVED', 'contact_id', ct.id, 'changed', changed);
end $$;
revoke all on function public.review_agent_submission(uuid, boolean, text) from public;
grant execute on function public.review_agent_submission(uuid, boolean, text) to anon, authenticated;

-- The ledger: every person Instinct added or completed, and how it went.
-- Instinct reads its own (agent key); the dashboard reads all (team).
create or replace function public.agent_ledger(p_days integer default 90) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid; out jsonb;
begin
  if coalesce(is_team_member(), false) then kid := null; else kid := agent_key(); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'submission_id', s.id, 'kind', s.kind, 'status', s.status, 'name', coalesce(ct.display_name, s.person_name),
           'company', coalesce(co.legal_name, co.normalized_name), 'contact_id', s.contact_id,
           'title', coalesce(ct.title, s.payload ->> 'title'), 'linkedin_url', coalesce(ct.profile_url, s.payload ->> 'linkedin_url'),
           'has_email', coalesce(ct.primary_email, s.payload ->> 'email') is not null,
           'changed', s.payload -> 'changed', 'review_note', s.review_note,
           'complete', ct.id is not null and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) = 0,
           'submitted_at', s.created_at, 'reviewed_at', s.reviewed_at) order by coalesce(s.reviewed_at, s.created_at) desc), '[]'::jsonb)
    into out
    from agent_submissions s
    left join contacts ct on ct.id = s.contact_id
    left join companies c0 on c0.id = coalesce(ct.company_id, s.company_id)
    left join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
   where s.kind in ('CONTACT', 'PROFILE') and (kid is null or s.key_id = kid)
     and s.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 90), 1), 365));
  if kid is not null then
    insert into agent_activity (key_id, action, detail) values (kid, 'ledger', jsonb_build_object('count', jsonb_array_length(out)));
  end if;
  return out;
end $$;
revoke all on function public.agent_ledger(integer) from public;
grant execute on function public.agent_ledger(integer) to anon, authenticated;

-- Jobs: each known person says what their profile still needs, and each job
-- how many profiles are incomplete, so Instinct can complete them while it
-- looks for new people.
create or replace function public.agent_jobs(p_limit integer default 25, p_offset integer default 0, p_region text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb; total integer; lim integer := least(greatest(coalesce(p_limit, 25), 1), 100); off integer := greatest(coalesce(p_offset, 0), 0); want text := nullif(upper(trim(coalesce(p_region, ''))), '');
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, c.id as company_id,
           coalesce(c.legal_name, c.normalized_name) as company,
           coalesce(c.domain, (select split_part(ct.primary_email, '@', 2) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                                and split_part(ct.primary_email, '@', 2) !~* '(gmail|yahoo|hotmail|outlook)\.' group by 1 order by count(*) desc limit 1)) as domain,
           c.domain is null as domain_unconfirmed, c.domain_source, c.country, c.region,
           m.canonical_name as molecule, o.score, o.priority, o.rationale,
           o.likely_need_type as likely_needs, o.decision_maker_role as target_roles, o.last_signal_at,
           (select coalesce(jsonb_agg(jsonb_build_object('contact_id', ct.id, 'name', ct.display_name, 'name_key', ct.normalized_name,
                     'title', ct.title, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
                     'linkedin', ct.profile_url, 'needs', agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name),
                     'pending_update', exists (select 1 from agent_submissions ps where ps.kind = 'PROFILE' and ps.status = 'PENDING' and ps.contact_id = ct.id))), '[]'::jsonb)
              from contacts ct where ct.company_id = c.id
               and ct.merged_into_contact_id is null and ct.hidden_reason is null) as known_contacts,
           (select coalesce(jsonb_agg(s.person_name), '[]'::jsonb) from agent_submissions s
             where s.company_id = c.id and s.kind = 'CONTACT' and s.status = 'PENDING') as already_submitted,
           (select count(*) from contacts ct where ct.company_id = c.id and ct.merged_into_contact_id is null and ct.hidden_reason is null
               and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) > 0) as profiles_to_complete,
           (select coalesce(jsonb_agg(jsonb_build_object('job_id', t.id, 'missing', t.missing_dimension,
                     'intent', t.search_intent)), '[]'::jsonb)
              from targeted_research_jobs t where t.opportunity_id = o.id and t.status in ('QUEUED','RUNNING')) as open_research
      from opportunities o
      join companies c0 on c0.id = o.company_id
      join companies c on c.id = coalesce(c0.merged_into_company_id, c0.id)
      join molecules m on m.id = o.molecule_id
     where o.priority in ('HOT','HIGH') and o.status <> 'dismissed' and (want is null or c.region = want)
     order by (select count(*) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                 and ct.merged_into_contact_id is null and ct.hidden_reason is null),
              o.score desc, o.last_signal_at desc nulls last
     limit lim offset off) j;
  select count(*) into total from opportunities o
    join companies c0 on c0.id = o.company_id join companies c on c.id = coalesce(c0.merged_into_company_id, c0.id)
   where o.priority in ('HOT','HIGH') and o.status <> 'dismissed' and (want is null or c.region = want);
  out := jsonb_build_object('region', coalesce(want, 'ALL'), 'total', total, 'offset', off, 'limit', lim, 'has_more', off + jsonb_array_length(out) < total, 'jobs', out);
  insert into agent_activity (key_id, action, detail) values (kid, 'jobs', jsonb_build_object('count', jsonb_array_length(out -> 'jobs'), 'offset', off));
  return out;
end $$;
