-- Instinct works through every visible contact, not only those on today's
-- HOT/HIGH leads: a queue of people whose profile still has gaps, best leads
-- first. For each it either completes the profile (agent_submit_profile),
-- records that nothing public was found (skipped for 30 days, free), or flags
-- the wrong person / someone who left (a team member approves the hiding).
-- When the queue is empty it goes back to agent_jobs for new people.

create table if not exists public.agent_profile_checks (
  id bigint generated always as identity primary key,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  key_id uuid references public.agent_keys(id) on delete set null,
  outcome text not null check (outcome in ('NOT_FOUND', 'COMPLETED', 'FLAGGED')),
  note text,
  checked_at timestamptz not null default now()
);
create index if not exists agent_profile_checks_contact_idx on public.agent_profile_checks (contact_id, checked_at desc);
alter table public.agent_profile_checks enable row level security;
revoke all on table public.agent_profile_checks from anon, authenticated;
grant select on table public.agent_profile_checks to authenticated;
drop policy if exists agent_profile_checks_read on public.agent_profile_checks;
create policy agent_profile_checks_read on public.agent_profile_checks for select to authenticated using (true);

-- agent_profile_queue {"p_limit": 25, "p_offset": 0, "p_region": "INTERNATIONAL"?}
create or replace function public.agent_profile_queue(p_limit integer default 25, p_offset integer default 0, p_region text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  lim integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  off integer := greatest(coalesce(p_offset, 0), 0);
  want text := nullif(upper(trim(coalesce(p_region, ''))), '');
  out jsonb; total integer; done_total integer;
begin
  create temporary table if not exists pq_rows (contact_id uuid, rank_priority int, best_score int, region text) on commit drop;
  truncate pq_rows;
  insert into pq_rows
  select ct.id,
         coalesce(min(case o.priority when 'HOT' then 0 when 'HIGH' then 1 when 'REVIEW' then 2 else 3 end), 4),
         coalesce(max(o.score), 0), co.region
    from contacts ct
    join companies c0 on c0.id = ct.company_id
    join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
    left join opportunities o on o.company_id in (co.id, c0.id) and o.status <> 'dismissed'
   where ct.merged_into_contact_id is null and ct.hidden_reason is null
     and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) > 0
     and (want is null or co.region = want)
     and not exists (select 1 from agent_submissions s where s.kind = 'PROFILE' and s.status = 'PENDING' and s.contact_id = ct.id)
     and not exists (select 1 from agent_profile_checks k where k.contact_id = ct.id and k.outcome = 'NOT_FOUND' and k.checked_at > now() - interval '30 days')
   group by ct.id, co.region;
  select count(*) into total from pq_rows;
  select count(*) into done_total from contacts ct where ct.merged_into_contact_id is null and ct.hidden_reason is null
     and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) = 0;
  select coalesce(jsonb_agg(row order by rp, bs desc, rg), '[]'::jsonb) into out from (
    select q.rank_priority as rp, q.best_score as bs, case q.region when 'INTERNATIONAL' then 0 else 1 end as rg,
           jsonb_build_object(
             'contact_id', ct.id, 'name', ct.display_name, 'title', ct.title, 'department', ct.department,
             'linkedin', ct.profile_url, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
             'email_status', ct.email_status,
             'needs', agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name),
             'company_id', co.id, 'company', coalesce(co.legal_name, co.normalized_name), 'domain', co.domain,
             'country', co.country, 'region', co.region,
             'leads', (select coalesce(jsonb_agg(jsonb_build_object('opportunity_id', o.id, 'molecule', m.canonical_name, 'priority', o.priority, 'score', o.score)
                                                 order by o.score desc), '[]'::jsonb)
                         from opportunities o join molecules m on m.id = o.molecule_id
                        where o.company_id in (co.id, c0.id) and o.status <> 'dismissed'),
             'found_in', (select coalesce(jsonb_agg(jsonb_build_object('url', src.url, 'type', src.source_type,
                                                    'affiliation', src.extraction_json ->> 'affiliation')), '[]'::jsonb)
                            from (select * from contact_sources cs where cs.contact_id = ct.id order by cs.id limit 3) src),
             'last_checked', (select max(k.checked_at) from agent_profile_checks k where k.contact_id = ct.id)) as row
      from pq_rows q
      join contacts ct on ct.id = q.contact_id
      join companies c0 on c0.id = ct.company_id
      join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
     order by q.rank_priority, q.best_score desc, case q.region when 'INTERNATIONAL' then 0 else 1 end, ct.id
     limit lim offset off) x;
  insert into agent_activity (key_id, action, detail) values (kid, 'profile_queue', jsonb_build_object('count', jsonb_array_length(out), 'offset', off));
  return jsonb_build_object('region', coalesce(want, 'ALL'), 'to_complete', total, 'complete', done_total, 'offset', off, 'limit', lim,
                            'has_more', off + jsonb_array_length(out) < total, 'contacts', out);
end $$;
revoke all on function public.agent_profile_queue(integer, integer, text) from public;
grant execute on function public.agent_profile_queue(integer, integer, text) to anon, authenticated;

-- agent_profile_skip {"p": {"contact_id", "outcome": "NOT_FOUND"|"WRONG_PERSON"|"LEFT_COMPANY", "reason"?, "evidence_urls"?}}
-- NOT_FOUND: nothing public; skipped for 30 days. Free (not counted against the daily limit).
-- WRONG_PERSON / LEFT_COMPANY: needs evidence; goes to the Research page, approval hides the person.
create or replace function public.agent_profile_skip(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  ct contacts;
  outcome text := upper(coalesce(p ->> 'outcome', ''));
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  sid uuid;
begin
  select * into ct from contacts where id = nullif(p ->> 'contact_id', '')::uuid;
  if ct.id is null then raise exception 'contact_id must come from agent_profile_queue or agent_jobs' using errcode = '22023'; end if;
  if outcome = 'NOT_FOUND' then
    insert into agent_profile_checks (contact_id, key_id, outcome, note) values (ct.id, kid, 'NOT_FOUND', left(p ->> 'reason', 500));
    insert into agent_activity (key_id, action, detail) values (kid, 'profile_not_found', jsonb_build_object('contact_id', ct.id));
    return jsonb_build_object('status', 'SKIPPED_30_DAYS');
  end if;
  if outcome not in ('WRONG_PERSON', 'LEFT_COMPANY') then
    raise exception 'outcome must be NOT_FOUND, WRONG_PERSON or LEFT_COMPANY' using errcode = '22023';
  end if;
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'a flag needs evidence_urls (http(s) links)' using errcode = '22023';
  end if;
  perform agent_check_quota(kid);
  if exists (select 1 from agent_submissions where kind = 'PROFILE' and status = 'PENDING' and contact_id = ct.id) then
    raise exception 'this person already has a pending update; wait for review' using errcode = '22023';
  end if;
  insert into agent_submissions (key_id, kind, company_id, contact_id, person_name, payload)
  values (kid, 'PROFILE', ct.company_id, ct.id, ct.display_name,
          jsonb_build_object('flag', outcome, 'reason', p ->> 'reason', 'evidence_urls', urls,
                             'current', jsonb_build_object('name', ct.display_name, 'title', ct.title, 'linkedin_url', ct.profile_url, 'email', ct.primary_email)))
  returning id into sid;
  insert into agent_profile_checks (contact_id, key_id, outcome, note) values (ct.id, kid, 'FLAGGED', outcome);
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_flag', jsonb_build_object('submission_id', sid, 'contact_id', ct.id));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING');
end $$;
revoke all on function public.agent_profile_skip(jsonb) from public;
grant execute on function public.agent_profile_skip(jsonb) to anon, authenticated;

-- Profile submissions also record a check, so the queue moves on.
create or replace function public.agent_profile_check_on_submit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'PROFILE' and coalesce(new.payload ->> 'flag', '') = '' and new.contact_id is not null then
    insert into agent_profile_checks (contact_id, key_id, outcome) values (new.contact_id, new.key_id, 'COMPLETED');
  end if;
  return new;
end $$;
drop trigger if exists agent_profile_check_on_submit on public.agent_submissions;
create trigger agent_profile_check_on_submit after insert on public.agent_submissions
  for each row execute function public.agent_profile_check_on_submit();

-- Approval now also handles flags (wrong person / left the company).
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
  -- A flag: Instinct found this is the wrong person or they left. Approving hides them.
  if p ->> 'flag' in ('WRONG_PERSON', 'LEFT_COMPANY') then
    update contacts set hidden_reason = case p ->> 'flag' when 'WRONG_PERSON' then 'agent_wrong_person' else 'agent_left_company' end
     where id = ct.id and hidden_reason is null;
    insert into contact_history (contact_id, entity_type, entity_id, field_name, old_value, new_value, change_origin, reason)
    values (ct.id, 'contact', ct.id, 'hidden_reason', null, to_jsonb(p ->> 'flag'), 'MANUAL', left('Instinct: ' || coalesce(p ->> 'reason', p ->> 'flag'), 500));
    update agent_submissions set status = 'APPROVED', review_note = p_note, reviewed_by = who, reviewed_at = now(),
           payload = payload || jsonb_build_object('changed', jsonb_build_object('hidden', jsonb_build_array(null, p ->> 'flag'))) where id = p_id;
    return jsonb_build_object('status', 'APPROVED', 'contact_id', ct.id, 'hidden', p ->> 'flag');
  end if;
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
