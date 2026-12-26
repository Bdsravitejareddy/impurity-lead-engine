-- Instinct agent access: a research and outreach assistant that works through
-- a few purpose-built functions, never through tables directly.
--
-- * The agent sends a revocable key in an `x-agent-key` header with the public
--   anon key. Only the key's SHA-256 hash is stored; team members create and
--   revoke keys from Settings.
-- * Contacts and email drafts the agent finds land in agent_submissions as
--   PENDING. Nothing reaches contacts until a team member approves it.
-- * The agent may log outreach touches (append-only, marked as the agent's),
--   and reads which drafts were approved and which follow-ups are due.
-- * Every call is recorded in agent_activity. Each key has a daily cap.

create table if not exists public.agent_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  key_hash text not null unique,
  daily_limit integer not null default 200 check (daily_limit between 1 and 2000),
  created_by text default (auth.jwt() ->> 'email'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table if not exists public.agent_submissions (
  id uuid primary key default gen_random_uuid(),
  key_id uuid references public.agent_keys(id) on delete set null,
  kind text not null check (kind in ('CONTACT','DRAFT')),
  opportunity_id uuid references public.opportunities(id) on delete set null,
  company_id uuid references public.companies(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  person_name text,
  payload jsonb not null,
  status text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED')),
  review_note text,
  reviewed_by text,
  reviewed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists agent_submissions_status_idx on public.agent_submissions (status, created_at desc);

create table if not exists public.agent_activity (
  id bigint generated always as identity primary key,
  key_id uuid references public.agent_keys(id) on delete set null,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.agent_keys enable row level security;
alter table public.agent_submissions enable row level security;
alter table public.agent_activity enable row level security;
revoke all on public.agent_keys, public.agent_submissions, public.agent_activity from anon;
grant select, insert, update on public.agent_keys to authenticated;
grant select on public.agent_submissions, public.agent_activity to authenticated;
grant all on public.agent_keys, public.agent_submissions, public.agent_activity to service_role;

drop policy if exists agent_keys_team on public.agent_keys;
create policy agent_keys_team on public.agent_keys for all to authenticated
  using (public.is_team_member()) with check (public.is_team_member());
drop policy if exists agent_submissions_read on public.agent_submissions;
create policy agent_submissions_read on public.agent_submissions for select to authenticated using (true);
drop policy if exists agent_activity_read on public.agent_activity;
create policy agent_activity_read on public.agent_activity for select to authenticated using (public.is_team_member());

-- Resolve the calling agent from its header; raises when missing, unknown or revoked.
create or replace function public.agent_key() returns uuid
language plpgsql security definer set search_path = public as $$
declare
  raw text := nullif(trim(coalesce(current_setting('request.headers', true)::json ->> 'x-agent-key', '')), '');
  kid uuid;
begin
  if raw is null then raise exception 'Missing x-agent-key header' using errcode = '28000'; end if;
  select id into kid from agent_keys
   where key_hash = encode(sha256(convert_to(raw, 'UTF8')), 'hex') and revoked_at is null;
  if kid is null then raise exception 'Invalid or revoked agent key' using errcode = '28000'; end if;
  update agent_keys set last_used_at = now() where id = kid;
  return kid;
end $$;

create or replace function public.agent_check_quota(kid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare used integer; cap integer;
begin
  select daily_limit into cap from agent_keys where id = kid;
  select count(*) into used from agent_activity
   where key_id = kid and created_at > now() - interval '1 day' and action like 'submit%';
  if used >= cap then raise exception 'Daily limit of % submissions reached', cap using errcode = '53400'; end if;
end $$;

create or replace function public.agent_norm(value text) returns text
language sql immutable as $$ select lower(trim(regexp_replace(coalesce(value, ''), '\s+', ' ', 'g'))) $$;

-- Same rule as the crawler's normalize_person_name for the common cases.
create or replace function public.agent_person_key(value text) returns text
language sql immutable as $$
  select trim(regexp_replace(
           regexp_replace(
             regexp_replace(lower(coalesce(value, '')), '[^[:alnum:][:space:]]', ' ', 'g'),
             '^\s*(dr|mr|mrs|ms|prof)\s+', '', 'g'),
           '\s+(phd|ph d|msc|mba|md)\s*$', '', 'g'))
$$;

-- 1. Work queue: HOT/HIGH leads, those with the fewest reachable people first,
--    with who is already known and any open research questions.
create or replace function public.agent_jobs(p_limit integer default 25) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, o.company_id,
           coalesce(c.legal_name, c.normalized_name) as company, c.domain, c.country,
           m.canonical_name as molecule, o.score, o.priority, o.rationale,
           o.likely_need_type as likely_needs, o.decision_maker_role as target_roles, o.last_signal_at,
           (select coalesce(jsonb_agg(jsonb_build_object('name', ct.display_name, 'title', ct.title,
                     'has_email', ct.primary_email is not null, 'linkedin', ct.profile_url)), '[]'::jsonb)
              from contacts ct where ct.company_id = o.company_id
               and ct.merged_into_contact_id is null and ct.hidden_reason is null) as known_contacts,
           (select coalesce(jsonb_agg(s.person_name), '[]'::jsonb) from agent_submissions s
             where s.company_id = o.company_id and s.kind = 'CONTACT' and s.status = 'PENDING') as already_submitted,
           (select coalesce(jsonb_agg(jsonb_build_object('job_id', t.id, 'missing', t.missing_dimension,
                     'intent', t.search_intent)), '[]'::jsonb)
              from targeted_research_jobs t where t.opportunity_id = o.id and t.status in ('QUEUED','RUNNING')) as open_research
      from opportunities o
      join companies c on c.id = o.company_id
      join molecules m on m.id = o.molecule_id
     where o.priority in ('HOT','HIGH') and o.status <> 'dismissed'
     order by (select count(*) from contacts ct where ct.company_id = o.company_id and ct.primary_email is not null
                 and ct.merged_into_contact_id is null and ct.hidden_reason is null),
              o.score desc, o.last_signal_at desc nulls last
     limit least(greatest(coalesce(p_limit, 25), 1), 100)) j;
  insert into agent_activity (key_id, action, detail) values (kid, 'jobs', jsonb_build_object('count', jsonb_array_length(out)));
  return out;
end $$;

-- 2. A person found for a lead. Stays PENDING until a team member approves it.
create or replace function public.agent_submit_contact(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  opp record;
  name text := trim(coalesce(p ->> 'name', ''));
  email text := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  linkedin text := nullif(trim(coalesce(p ->> 'linkedin_url', '')), '');
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  existing uuid;
  sid uuid;
begin
  perform agent_check_quota(kid);
  select o.id, o.company_id into opp from opportunities o where o.id = nullif(p ->> 'opportunity_id', '')::uuid;
  if opp.id is null then raise exception 'opportunity_id must be one returned by agent_jobs' using errcode = '22023'; end if;
  if name !~ '^\S+(\s+\S+){1,4}$' then raise exception 'name must be a person''s full name' using errcode = '22023'; end if;
  if length(coalesce(p ->> 'title', '')) < 2 then raise exception 'title is required' using errcode = '22023'; end if;
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'evidence_urls must be a non-empty list of http(s) links' using errcode = '22023';
  end if;
  if email is not null and email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'email is not valid' using errcode = '22023'; end if;
  if linkedin is not null and linkedin !~* '^https?://([a-z]{2,3}\.)?(www\.)?linkedin\.com/in/' then
    raise exception 'linkedin_url must be a linkedin.com/in/ profile link' using errcode = '22023';
  end if;

  select id into existing from agent_submissions
   where kind = 'CONTACT' and status = 'PENDING' and company_id = opp.company_id
     and agent_person_key(person_name) = agent_person_key(name);
  if existing is not null then
    update agent_submissions
       set payload = payload || p || jsonb_build_object('evidence_urls', (
             select jsonb_agg(distinct u) from (
               select jsonb_array_elements_text(coalesce(payload -> 'evidence_urls', '[]'::jsonb)) u
               union select jsonb_array_elements_text(urls)) all_urls)),
           key_id = kid, created_at = now()
     where id = existing;
    sid := existing;
  else
    insert into agent_submissions (key_id, kind, opportunity_id, company_id, person_name, payload)
    values (kid, 'CONTACT', opp.id, opp.company_id, name, p) returning id into sid;
  end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_contact', jsonb_build_object('submission_id', sid, 'name', name));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING', 'updated', existing is not null);
end $$;

-- 3. An email or LinkedIn message for a known contact or a pending contact submission.
create or replace function public.agent_submit_draft(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  channel text := upper(coalesce(p ->> 'channel', 'EMAIL'));
  body text := trim(coalesce(p ->> 'body', ''));
  cid uuid := nullif(p ->> 'contact_id', '')::uuid;
  parent agent_submissions;
  person text;
  company uuid;
  sid uuid;
begin
  perform agent_check_quota(kid);
  if channel not in ('EMAIL','LINKEDIN') then raise exception 'channel must be EMAIL or LINKEDIN' using errcode = '22023'; end if;
  if length(body) < 20 then raise exception 'body is required' using errcode = '22023'; end if;
  if channel = 'EMAIL' and (length(body) > 4000 or length(coalesce(p ->> 'subject', '')) < 3) then
    raise exception 'email drafts need a subject and a body under 4000 characters' using errcode = '22023';
  end if;
  if channel = 'LINKEDIN' and length(body) > 300 then raise exception 'LinkedIn notes must be 300 characters or fewer' using errcode = '22023'; end if;
  if cid is not null then
    select display_name, company_id into person, company from contacts where id = cid;
    if person is null then raise exception 'contact_id not found' using errcode = '22023'; end if;
  else
    select * into parent from agent_submissions where id = nullif(p ->> 'contact_submission_id', '')::uuid and kind = 'CONTACT';
    if parent.id is null then raise exception 'give contact_id or contact_submission_id' using errcode = '22023'; end if;
    person := parent.person_name; company := parent.company_id; cid := parent.contact_id;
  end if;
  insert into agent_submissions (key_id, kind, opportunity_id, company_id, contact_id, person_name, payload)
  values (kid, 'DRAFT', coalesce(nullif(p ->> 'opportunity_id', '')::uuid, parent.opportunity_id), company, cid, person,
          p || jsonb_build_object('channel', channel)) returning id into sid;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_draft', jsonb_build_object('submission_id', sid, 'channel', channel));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING');
end $$;

-- 4. Drafts a team member approved and that have not been sent yet.
create or replace function public.agent_approved_drafts() returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('submission_id', s.id, 'contact_id', s.contact_id, 'name', s.person_name,
           'email', ct.primary_email, 'linkedin_url', ct.profile_url, 'channel', s.payload ->> 'channel',
           'subject', s.payload ->> 'subject', 'body', s.payload ->> 'body', 'approved_at', s.reviewed_at,
           'review_note', s.review_note) order by s.reviewed_at), '[]'::jsonb) into out
    from agent_submissions s left join contacts ct on ct.id = s.contact_id
   where s.kind = 'DRAFT' and s.status = 'APPROVED' and s.sent_at is null;
  insert into agent_activity (key_id, action, detail) values (kid, 'approved_drafts', jsonb_build_object('count', jsonb_array_length(out)));
  return out;
end $$;

-- 5. Record an outreach event (sent, reply, meeting...). Marks an approved draft as sent.
create or replace function public.agent_log_touch(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  cid uuid := nullif(p ->> 'contact_id', '')::uuid;
  draft agent_submissions;
  pkey text;
  tid uuid;
begin
  perform agent_check_quota(kid);
  select * into draft from agent_submissions where id = nullif(p ->> 'submission_id', '')::uuid and kind = 'DRAFT';
  cid := coalesce(cid, draft.contact_id);
  if cid is null and nullif(p ->> 'email', '') is not null then
    select id into cid from contacts where lower(primary_email) = lower(p ->> 'email') and merged_into_contact_id is null limit 1;
  end if;
  if cid is null or not exists (select 1 from contacts where id = cid) then
    raise exception 'give contact_id, an approved draft submission_id, or the email of a known contact' using errcode = '22023';
  end if;
  select agent_norm(coalesce(c.legal_name, c.normalized_name)) || '|' || agent_norm(m.canonical_name) into pkey
    from opportunities o join companies c on c.id = o.company_id join molecules m on m.id = o.molecule_id
   where o.id = coalesce(nullif(p ->> 'opportunity_id', '')::uuid, draft.opportunity_id);
  insert into contact_touches (contact_id, pipeline_key, channel, direction, outcome, notes, next_step, next_step_due, occurred_at, logged_by)
  values (cid, pkey, upper(coalesce(p ->> 'channel', 'EMAIL')), upper(coalesce(p ->> 'direction', 'OUTBOUND')),
          upper(coalesce(p ->> 'outcome', 'SENT')), left(p ->> 'notes', 2000), left(p ->> 'next_step', 300),
          nullif(p ->> 'next_step_due', '')::date, coalesce(nullif(p ->> 'occurred_at', '')::timestamptz, now()), 'instinct-agent')
  returning id into tid;
  if draft.id is not null and draft.status = 'APPROVED' then update agent_submissions set sent_at = now() where id = draft.id; end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_touch', jsonb_build_object('touch_id', tid, 'contact_id', cid));
  return jsonb_build_object('touch_id', tid);
end $$;

-- 6. Recent outreach and due follow-ups, to recommend next steps.
create or replace function public.agent_outreach(p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.occurred_at desc), '[]'::jsonb) into out from (
    select tc.id as touch_id, tc.contact_id, ct.display_name as name, ct.title, ct.primary_email as email,
           coalesce(co.legal_name, co.normalized_name) as company, tc.pipeline_key, tc.channel, tc.direction, tc.outcome,
           tc.notes, tc.next_step, tc.next_step_due, tc.occurred_at
      from contact_touches tc join contacts ct on ct.id = tc.contact_id join companies co on co.id = ct.company_id
     where tc.occurred_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365))
        or (tc.next_step_due is not null and tc.next_step_due <= current_date + 7)) t;
  insert into agent_activity (key_id, action, detail) values (kid, 'outreach', jsonb_build_object('count', jsonb_array_length(out)));
  return out;
end $$;

-- Team review: approve a contact (creates or fills in the contact with its sources)
-- or a draft (stores it on the contact so the agent may send it), or reject either.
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

revoke all on function public.agent_key(), public.agent_check_quota(uuid) from public;
revoke all on function public.agent_jobs(integer), public.agent_submit_contact(jsonb), public.agent_submit_draft(jsonb),
  public.agent_approved_drafts(), public.agent_log_touch(jsonb), public.agent_outreach(integer),
  public.review_agent_submission(uuid, boolean, text) from public;
grant execute on function public.agent_jobs(integer), public.agent_submit_contact(jsonb), public.agent_submit_draft(jsonb),
  public.agent_approved_drafts(), public.agent_log_touch(jsonb), public.agent_outreach(integer) to anon, authenticated;
grant execute on function public.review_agent_submission(uuid, boolean, text) to authenticated;
