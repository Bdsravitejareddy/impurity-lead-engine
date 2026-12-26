-- Data issues: one place where bad data is caught and fixed without a code change.
--
--   GUARD     the daily data-quality job (scripts/data_quality.py) finds suspect
--             company names, websites, countries, duplicates and contacts. Safe
--             fixes it applies itself (AUTO_FIXED); the rest stay OPEN.
--   INSTINCT  reads OPEN issues (agent_data_issues), researches them and proposes
--             a fix with evidence (agent_propose_fix), or reports a new issue.
--   TEAM      approves or dismisses PROPOSED fixes on the Research page
--             (review_data_issue). A proposed website that the guard verifies
--             against the homepage is applied automatically.

create table if not exists public.data_issues (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('COMPANY_NAME', 'COMPANY_DOMAIN', 'COMPANY_COUNTRY', 'DUPLICATE_COMPANY',
                                     'CONTACT_WRONG_COMPANY', 'CONTACT_EMAIL', 'OTHER')),
  company_id uuid references public.companies(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete cascade,
  other_company_id uuid references public.companies(id) on delete cascade,  -- DUPLICATE_COMPANY: merge into this one
  current_value text,
  proposed_value text,
  detail text,
  evidence_urls jsonb not null default '[]'::jsonb,
  source text not null default 'GUARD' check (source in ('GUARD', 'INSTINCT', 'TEAM')),
  proposed_by text,
  status text not null default 'OPEN' check (status in ('OPEN', 'PROPOSED', 'FIXED', 'AUTO_FIXED', 'DISMISSED')),
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text
);
-- One live issue per problem; a dismissed one is not raised again.
create unique index if not exists data_issues_live_key on public.data_issues (dedupe_key) where status in ('OPEN', 'PROPOSED', 'DISMISSED');
create index if not exists data_issues_status_idx on public.data_issues (status, created_at desc);

alter table public.data_issues enable row level security;
revoke all on table public.data_issues from anon;
grant select on table public.data_issues to authenticated;
grant all on table public.data_issues to service_role;
drop policy if exists data_issues_read on public.data_issues;
create policy data_issues_read on public.data_issues for select to authenticated using (true);

-- Instinct: open and proposed issues to work on, newest leads' companies first.
create or replace function public.agent_data_issues(p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(x)::jsonb), '[]'::jsonb) into out from (
    select d.id as issue_id, d.kind, d.status, d.company_id, coalesce(c.legal_name, c.normalized_name) as company, c.domain,
           d.contact_id, ct.display_name as contact, d.other_company_id, coalesce(oc.legal_name, oc.normalized_name) as other_company,
           d.current_value, d.proposed_value, d.detail, d.evidence_urls, d.source, d.created_at
      from data_issues d
      left join companies c on c.id = d.company_id
      left join contacts ct on ct.id = d.contact_id
      left join companies oc on oc.id = d.other_company_id
     where d.status = 'OPEN'
     order by (select max(o.score) from opportunities o where o.company_id = d.company_id) desc nulls last, d.created_at
     limit least(greatest(coalesce(p_limit, 50), 1), 200)) x;
  insert into agent_activity (key_id, action, detail) values (kid, 'data_issues', jsonb_build_object('count', jsonb_array_length(out)));
  return out;
end $$;
revoke all on function public.agent_data_issues(integer) from public;
grant execute on function public.agent_data_issues(integer) to anon, authenticated;

-- Instinct proposes a fix for an open issue (issue_id), or reports a new one
-- (kind + company_id / contact_id). evidence_urls are required.
-- {"p": {"issue_id"? | "kind", "company_id"?, "contact_id"?, "other_company_id"?,
--        "proposed_value"?, "detail", "evidence_urls": [...]}}
create or replace function public.agent_propose_fix(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  d data_issues;
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  k text := upper(coalesce(p ->> 'kind', ''));
  proposed text := nullif(trim(coalesce(p ->> 'proposed_value', '')), '');
  cur text;
  cid uuid := nullif(p ->> 'company_id', '')::uuid;
  ctid uuid := nullif(p ->> 'contact_id', '')::uuid;
  other uuid := nullif(p ->> 'other_company_id', '')::uuid;
begin
  perform agent_check_quota(kid);
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'evidence_urls must be a non-empty list of http(s) links' using errcode = '22023';
  end if;
  if nullif(p ->> 'issue_id', '') is not null then
    select * into d from data_issues where id = (p ->> 'issue_id')::uuid;
    if d.id is null or d.status not in ('OPEN', 'PROPOSED') then raise exception 'issue not found or already resolved' using errcode = '22023'; end if;
    k := d.kind; cid := coalesce(d.company_id, cid); ctid := coalesce(d.contact_id, ctid); other := coalesce(other, d.other_company_id);
  end if;
  if k not in ('COMPANY_NAME', 'COMPANY_DOMAIN', 'COMPANY_COUNTRY', 'DUPLICATE_COMPANY', 'CONTACT_WRONG_COMPANY', 'CONTACT_EMAIL', 'OTHER') then
    raise exception 'kind must be COMPANY_NAME, COMPANY_DOMAIN, COMPANY_COUNTRY, DUPLICATE_COMPANY, CONTACT_WRONG_COMPANY, CONTACT_EMAIL or OTHER' using errcode = '22023';
  end if;
  if k like 'COMPANY%' or k = 'DUPLICATE_COMPANY' then
    if cid is null or not exists (select 1 from companies where id = cid) then raise exception 'company_id is required' using errcode = '22023'; end if;
  end if;
  if k like 'CONTACT%' then
    select company_id into cid from contacts where id = ctid;
    if cid is null then raise exception 'contact_id is required' using errcode = '22023'; end if;
  end if;
  if k = 'DUPLICATE_COMPANY' and (other is null or other = cid or not exists (select 1 from companies where id = other)) then
    raise exception 'other_company_id (the company to merge into) is required' using errcode = '22023';
  end if;
  if k in ('COMPANY_NAME', 'COMPANY_COUNTRY') and proposed is null then raise exception 'proposed_value is required' using errcode = '22023'; end if;
  if k = 'COMPANY_DOMAIN' then
    proposed := lower(regexp_replace(coalesce(proposed, ''), '^(https?://)?(www\.)?([^/]+).*$', '\3'));
    if proposed !~ '^[a-z0-9.-]+\.[a-z]{2,}$' then raise exception 'proposed_value must be a website like example.com' using errcode = '22023'; end if;
  end if;
  select case k when 'COMPANY_NAME' then legal_name when 'COMPANY_DOMAIN' then domain when 'COMPANY_COUNTRY' then country end
    into cur from companies where id = cid;
  if k like 'CONTACT%' then select case k when 'CONTACT_EMAIL' then primary_email else display_name end into cur from contacts where id = ctid; end if;
  if d.id is not null then
    update data_issues set proposed_value = proposed, detail = coalesce(nullif(p ->> 'detail', ''), detail),
           evidence_urls = (select coalesce(jsonb_agg(distinct u), '[]'::jsonb) from jsonb_array_elements_text(evidence_urls || urls) u),
           other_company_id = other, status = 'PROPOSED', proposed_by = 'instinct', updated_at = now()
     where id = d.id returning * into d;
  else
    insert into data_issues (kind, company_id, contact_id, other_company_id, current_value, proposed_value, detail, evidence_urls,
                             source, proposed_by, status, dedupe_key)
    values (k, cid, ctid, other, cur, proposed, left(p ->> 'detail', 1000), urls, 'INSTINCT', 'instinct', 'PROPOSED',
            lower(k) || ':' || coalesce(ctid::text, cid::text) || ':' || coalesce(proposed, other::text, ''))
    on conflict (dedupe_key) where status in ('OPEN', 'PROPOSED', 'DISMISSED') do update
      set evidence_urls = (select coalesce(jsonb_agg(distinct u), '[]'::jsonb) from jsonb_array_elements_text(data_issues.evidence_urls || excluded.evidence_urls) u),
          updated_at = now()
    returning * into d;
  end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_fix', jsonb_build_object('issue_id', d.id, 'kind', d.kind));
  return jsonb_build_object('issue_id', d.id, 'status', d.status);
end $$;
revoke all on function public.agent_propose_fix(jsonb) from public;
grant execute on function public.agent_propose_fix(jsonb) to anon, authenticated;

-- Apply a fix (shared by team approval and the guard's verified auto-fixes).
create or replace function public.apply_data_issue(p_id uuid, p_by text, p_status text default 'FIXED') returns jsonb
language plpgsql security definer set search_path = public as $$
declare d data_issues;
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
      update contacts set hidden_reason = 'wrong_company' where id = d.contact_id and hidden_reason is null;
    when 'CONTACT_EMAIL' then
      update contacts set primary_email = nullif(lower(d.proposed_value), ''),
                          email_status = case when nullif(d.proposed_value, '') is null then 'ROLE_ONLY' else 'VERIFIED_PUBLIC' end
       where id = d.contact_id;
    else
      null;  -- OTHER: a note for the team; resolving it changes no data.
  end case;
  update data_issues set status = p_status, resolved_at = now(), resolved_by = p_by, updated_at = now() where id = p_id;
  return jsonb_build_object('status', p_status, 'kind', d.kind);
end $$;
revoke all on function public.apply_data_issue(uuid, text, text) from public, anon, authenticated;
grant execute on function public.apply_data_issue(uuid, text, text) to service_role;

create or replace function public.review_data_issue(p_id uuid, p_approve boolean, p_proposed_value text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare who text := coalesce(auth.jwt() ->> 'email', 'team');
begin
  if not coalesce(is_team_member(), false) then raise exception 'Only team members can review data issues' using errcode = '42501'; end if;
  if not p_approve then
    update data_issues set status = 'DISMISSED', resolved_at = now(), resolved_by = who, updated_at = now()
     where id = p_id and status in ('OPEN', 'PROPOSED');
    return jsonb_build_object('status', 'DISMISSED');
  end if;
  -- The reviewer may type the value themselves (e.g. a name for an OPEN issue).
  if nullif(trim(coalesce(p_proposed_value, '')), '') is not null then
    update data_issues set proposed_value = trim(p_proposed_value), updated_at = now() where id = p_id;
  end if;
  if exists (select 1 from data_issues where id = p_id and kind in ('COMPANY_NAME', 'COMPANY_DOMAIN', 'COMPANY_COUNTRY', 'CONTACT_EMAIL')
              and proposed_value is null and kind <> 'CONTACT_EMAIL') then
    raise exception 'type the corrected value first' using errcode = '22023';
  end if;
  return apply_data_issue(p_id, who, 'FIXED');
end $$;
revoke all on function public.review_data_issue(uuid, boolean, text) from public;
grant execute on function public.review_data_issue(uuid, boolean, text) to authenticated;
