-- Raw professional profiles from research agents: an additive, storage-only layer.
--
-- Agents submit structured professional information (agent_submit_raw_profile),
-- read it back (agent_get_raw_profiles) and track their own processing of it
-- (agent_update_raw_profile_status). Nothing here interprets, scores or changes
-- contacts, companies, leads or any existing API. Docs: docs/agent-raw-profiles.md.
--
-- Auth and quota are the existing agent ones: the x-agent-key header (agent_key())
-- and agent_check_quota(): each submit call counts once against the key's daily
-- limit, whatever its batch size (max 50 profiles). Reads and status updates are free.
--
-- Versions: one row per distinct version of a person's profile. The newest is
-- is_latest; older ones stay as history. Resubmitting identical content is a
-- DUPLICATE (only new source links are added). "merge": true layers the new
-- fields over the latest version instead of replacing it.

create table if not exists public.agent_raw_profiles (
  id uuid primary key default gen_random_uuid(),
  identity_key text not null,                 -- contact:<uuid> | url:<normalised profile url> | name:<person key>|<company>
  version integer not null default 1,
  is_latest boolean not null default true,
  previous_id uuid references public.agent_raw_profiles(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  company_id uuid references public.companies(id) on delete set null,
  profile_url text,
  full_name text,
  current_company text,
  current_title text,
  profile_data jsonb not null default '{}'::jsonb,
  raw_source_data jsonb,
  source_urls jsonb not null default '[]'::jsonb,
  collection_method text not null default 'PUBLIC_WEB'
    check (collection_method in ('PUBLIC_WEB', 'PUBLIC_RECORD', 'COMPANY_PUBLISHED', 'USER_PROVIDED', 'LICENSED_DATA')),
  content_hash text not null,
  payload_bytes integer not null default 0,
  agent_key_id uuid references public.agent_keys(id) on delete set null,
  processing_status text not null default 'PENDING' check (processing_status in ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED')),
  processing_attempts integer not null default 0,
  claimed_at timestamptz,
  collected_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_error text
);
-- One latest version per person, and version numbers never repeat.
create unique index if not exists agent_raw_profiles_latest on public.agent_raw_profiles (identity_key) where is_latest;
create unique index if not exists agent_raw_profiles_version on public.agent_raw_profiles (identity_key, version);
create index if not exists agent_raw_profiles_contact on public.agent_raw_profiles (contact_id, collected_at desc);
create index if not exists agent_raw_profiles_company on public.agent_raw_profiles (company_id, collected_at desc);
create index if not exists agent_raw_profiles_status on public.agent_raw_profiles (processing_status, collected_at);
create index if not exists agent_raw_profiles_collected on public.agent_raw_profiles (collected_at desc, id);

-- Ingestion and processing log.
create table if not exists public.agent_raw_profile_events (
  id uuid primary key default gen_random_uuid(),
  raw_profile_id uuid references public.agent_raw_profiles(id) on delete cascade,
  agent_key_id uuid references public.agent_keys(id) on delete set null,
  action text not null check (action in ('CREATED', 'NEW_VERSION', 'DUPLICATE', 'REJECTED', 'CLAIMED', 'STATUS')),
  from_status text,
  to_status text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_raw_profile_events_profile on public.agent_raw_profile_events (raw_profile_id, created_at);
create index if not exists agent_raw_profile_events_created on public.agent_raw_profile_events (created_at desc);

-- No direct access for the browser roles: agents go through the RPCs below; team
-- members may read (nothing in the dashboard uses this yet).
alter table public.agent_raw_profiles enable row level security;
alter table public.agent_raw_profile_events enable row level security;
revoke all on table public.agent_raw_profiles, public.agent_raw_profile_events from anon, authenticated;
grant select on table public.agent_raw_profiles, public.agent_raw_profile_events to authenticated;
grant all on table public.agent_raw_profiles, public.agent_raw_profile_events to service_role;
drop policy if exists agent_raw_profiles_team_read on public.agent_raw_profiles;
create policy agent_raw_profiles_team_read on public.agent_raw_profiles for select to authenticated using (coalesce(is_team_member(), false));
drop policy if exists agent_raw_profile_events_team_read on public.agent_raw_profile_events;
create policy agent_raw_profile_events_team_read on public.agent_raw_profile_events for select to authenticated using (coalesce(is_team_member(), false));

create or replace function public.agent_norm_url(p_url text) returns text
language sql immutable set search_path = '' as $$
  select nullif(lower(regexp_replace(regexp_replace(trim(coalesce(p_url, '')), '^https?://(www\.|[a-z]{2}\.)?', '', 'i'), '([?#].*$)|(/+$)', '', 'g')), '')
$$;

-- Profile-link lookups (filtering, and matching a link to an earlier submission).
create index if not exists agent_raw_profiles_url on public.agent_raw_profiles (public.agent_norm_url(profile_url));

-- The JSON shape of one stored row (raw_source_data only on request).
create or replace function public.agent_raw_profile_json(r public.agent_raw_profiles, p_include_raw boolean) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'version', r.version, 'is_latest', r.is_latest, 'previous_id', r.previous_id,
    'contact_id', r.contact_id, 'company_id', r.company_id, 'profile_url', r.profile_url, 'full_name', r.full_name,
    'current_company', r.current_company, 'current_title', r.current_title, 'profile_data', r.profile_data,
    'source_urls', r.source_urls, 'collection_method', r.collection_method, 'content_hash', r.content_hash,
    'processing_status', r.processing_status, 'processing_attempts', r.processing_attempts, 'processing_error', r.processing_error,
    'collected_at', r.collected_at, 'created_at', r.created_at, 'updated_at', r.updated_at, 'processed_at', r.processed_at)
    || case when p_include_raw then jsonb_build_object('raw_source_data', r.raw_source_data) else '{}'::jsonb end
$$;

-- Store one profile (called per item by agent_submit_raw_profile; raises on invalid input).
create or replace function public.agent_raw_profile_ingest(kid uuid, item jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  list_keys text[] := array['experience', 'positions', 'education', 'skills', 'certifications', 'licences', 'awards', 'projects',
                            'activities', 'publications', 'patents', 'conferences', 'memberships', 'contact_info', 'colleagues',
                            'relationships', 'responsibilities', 'languages'];
  k text;
  bytes integer := octet_length(item::text);
  cid uuid; coid uuid; ccomp uuid;
  url text; name text; cur_company text; cur_title text;
  pdata jsonb; raw jsonb; urls jsonb;
  method text; collected timestamptz; merge boolean;
  identity text; latest agent_raw_profiles; hash text; r agent_raw_profiles;
begin
  if jsonb_typeof(item) is distinct from 'object' then raise exception 'each profile must be a JSON object' using errcode = '22023'; end if;
  if bytes > 262144 then raise exception 'profile is % bytes; the limit is 256 KB', bytes using errcode = '54000'; end if;
  begin
    cid := nullif(item ->> 'contact_id', '')::uuid;
    coid := nullif(item ->> 'company_id', '')::uuid;
  exception when invalid_text_representation then
    raise exception 'contact_id and company_id must be UUIDs' using errcode = '22023';
  end;
  if cid is not null then
    select company_id into ccomp from contacts where id = cid;
    if not found then raise exception 'unknown contact_id %', cid using errcode = '22023'; end if;
  end if;
  coid := coalesce(coid, ccomp);
  if coid is not null and not exists (select 1 from companies where id = coid) then raise exception 'unknown company_id %', coid using errcode = '22023'; end if;

  pdata := coalesce(item -> 'profile_data', '{}'::jsonb);
  if jsonb_typeof(pdata) <> 'object' then raise exception 'profile_data must be a JSON object' using errcode = '22023'; end if;
  foreach k in array list_keys loop
    if pdata ? k and jsonb_typeof(pdata -> k) not in ('array', 'null') then
      raise exception 'profile_data.% must be a list', k using errcode = '22023';
    end if;
  end loop;
  raw := item -> 'raw_source_data';
  if raw is not null and jsonb_typeof(raw) not in ('object', 'array', 'null') then
    raise exception 'raw_source_data must be a JSON object or list' using errcode = '22023';
  end if;
  if jsonb_typeof(raw) = 'null' then raw := null; end if;

  url := nullif(trim(coalesce(item ->> 'profile_url', pdata ->> 'profile_url', '')), '');
  if url is not null and url !~* '^https?://[^\s/]+\.[^\s]+' then raise exception 'profile_url must be an http(s) link' using errcode = '22023'; end if;
  name := nullif(left(trim(coalesce(item ->> 'full_name', pdata ->> 'full_name', '')), 200), '');
  cur_company := nullif(left(trim(coalesce(item ->> 'current_company', pdata ->> 'current_company', '')), 200), '');
  cur_title := nullif(left(trim(coalesce(item ->> 'current_title', pdata ->> 'current_title', '')), 300), '');
  if cid is null and url is null and name is null then
    raise exception 'give contact_id, profile_url or full_name' using errcode = '22023';
  end if;

  urls := coalesce(item -> 'source_urls', '[]'::jsonb);
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0 or jsonb_array_length(urls) > 50
     or exists (select 1 from jsonb_array_elements(urls) u where jsonb_typeof(u) <> 'string' or u #>> '{}' !~* '^https?://') then
    raise exception 'source_urls must be a list of 1 to 50 http(s) links' using errcode = '22023';
  end if;
  method := upper(coalesce(nullif(item ->> 'collection_method', ''), 'PUBLIC_WEB'));
  if method not in ('PUBLIC_WEB', 'PUBLIC_RECORD', 'COMPANY_PUBLISHED', 'USER_PROVIDED', 'LICENSED_DATA') then
    raise exception 'collection_method must be PUBLIC_WEB, PUBLIC_RECORD, COMPANY_PUBLISHED, USER_PROVIDED or LICENSED_DATA' using errcode = '22023';
  end if;
  begin
    collected := coalesce(nullif(item ->> 'collected_at', '')::timestamptz, now());
  exception when others then
    raise exception 'collected_at must be an ISO-8601 time' using errcode = '22023';
  end;
  if collected > now() + interval '1 day' then raise exception 'collected_at is in the future' using errcode = '22023'; end if;
  merge := coalesce((item ->> 'merge')::boolean, false);

  -- Who is this? A known contact, else a profile URL already seen, else name + company.
  if cid is not null then
    identity := 'contact:' || cid;
  elsif url is not null then
    select p.identity_key, p.contact_id into identity, cid from agent_raw_profiles p
     where p.is_latest and agent_norm_url(p.profile_url) = agent_norm_url(url)
     order by (p.contact_id is not null) desc, p.updated_at desc limit 1;
    identity := coalesce(identity, 'url:' || agent_norm_url(url));
  else
    identity := 'name:' || agent_person_key(name) || '|' || coalesce(coid::text, agent_norm(cur_company));
  end if;

  -- Serialise writers for the same person (concurrency-safe dedupe and versioning).
  perform pg_advisory_xact_lock(hashtextextended(identity, 0));
  select * into latest from agent_raw_profiles where identity_key = identity and is_latest for update;

  if merge and latest.id is not null then
    pdata := latest.profile_data || pdata;
    raw := coalesce(raw, latest.raw_source_data);
    url := coalesce(url, latest.profile_url);
    name := coalesce(name, latest.full_name);
    cur_company := coalesce(cur_company, latest.current_company);
    cur_title := coalesce(cur_title, latest.current_title);
    coid := coalesce(coid, latest.company_id);
    cid := coalesce(cid, latest.contact_id);
  end if;

  -- Content identity: everything but provenance (source links and collection time).
  hash := md5(jsonb_build_object('name', name, 'url', url, 'company', cur_company, 'title', cur_title,
                                 'contact', cid, 'company_id', coid, 'profile', pdata, 'raw', raw)::text);
  urls := (select jsonb_agg(distinct u) from jsonb_array_elements_text(urls || coalesce(case when merge or latest.content_hash = hash then latest.source_urls end, '[]'::jsonb)) u);

  if latest.id is not null and latest.content_hash = hash then
    update agent_raw_profiles set source_urls = urls, updated_at = now() where id = latest.id returning * into r;
    insert into agent_raw_profile_events (raw_profile_id, agent_key_id, action, detail)
    values (r.id, kid, 'DUPLICATE', jsonb_build_object('version', r.version));
    return jsonb_build_object('status', 'DUPLICATE', 'id', r.id, 'version', r.version, 'identity_key', identity);
  end if;

  if latest.id is not null then
    update agent_raw_profiles set is_latest = false, updated_at = now() where id = latest.id;
  end if;
  insert into agent_raw_profiles (identity_key, version, is_latest, previous_id, contact_id, company_id, profile_url, full_name,
                                  current_company, current_title, profile_data, raw_source_data, source_urls, collection_method,
                                  content_hash, payload_bytes, agent_key_id, collected_at)
  values (identity, coalesce(latest.version, 0) + 1, true, latest.id, cid, coid, url, name, cur_company, cur_title, pdata, raw,
          urls, method, hash, bytes, kid, collected)
  returning * into r;
  insert into agent_raw_profile_events (raw_profile_id, agent_key_id, action, to_status, detail)
  values (r.id, kid, case when latest.id is null then 'CREATED' else 'NEW_VERSION' end, 'PENDING',
          jsonb_build_object('version', r.version, 'bytes', bytes, 'merged', merge and latest.id is not null));
  return jsonb_build_object('status', case when latest.id is null then 'CREATED' else 'NEW_VERSION' end,
                            'id', r.id, 'version', r.version, 'previous_id', latest.id, 'identity_key', identity);
end $$;
revoke all on function public.agent_raw_profile_ingest(uuid, jsonb) from public, anon, authenticated;

-- {"p": {profile}} or {"p": {"profiles": [up to 50 profiles]}}. Each profile is
-- stored or rejected on its own; one bad profile never fails the batch.
create or replace function public.agent_submit_raw_profile(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  items jsonb;
  item jsonb;
  i integer := 0;
  res jsonb;
  results jsonb := '[]'::jsonb;
  bytes integer := octet_length(coalesce(p, 'null'::jsonb)::text);
begin
  perform agent_check_quota(kid);
  if bytes > 2097152 then raise exception 'request is % bytes; the limit is 2 MB', bytes using errcode = '54000'; end if;
  items := case when jsonb_typeof(p) = 'object' and p ? 'profiles' then p -> 'profiles' else jsonb_build_array(p) end;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) = 0 then raise exception 'send a profile object or {"profiles": [...]}' using errcode = '22023'; end if;
  if jsonb_array_length(items) > 50 then raise exception 'at most 50 profiles per call' using errcode = '54000'; end if;
  for item in select value from jsonb_array_elements(items) loop
    begin
      res := agent_raw_profile_ingest(kid, item);
    exception when others then
      res := jsonb_build_object('status', 'REJECTED', 'error', sqlerrm);
      insert into agent_raw_profile_events (agent_key_id, action, detail)
      values (kid, 'REJECTED', jsonb_build_object('error', sqlerrm, 'index', i,
                                                  'full_name', left(item ->> 'full_name', 200), 'profile_url', left(item ->> 'profile_url', 500)));
    end;
    results := results || jsonb_build_array(jsonb_build_object('index', i) || res);
    i := i + 1;
  end loop;
  res := jsonb_build_object(
    'received', i,
    'created', (select count(*) from jsonb_array_elements(results) x where x ->> 'status' = 'CREATED'),
    'new_versions', (select count(*) from jsonb_array_elements(results) x where x ->> 'status' = 'NEW_VERSION'),
    'duplicates', (select count(*) from jsonb_array_elements(results) x where x ->> 'status' = 'DUPLICATE'),
    'rejected', (select count(*) from jsonb_array_elements(results) x where x ->> 'status' = 'REJECTED'));
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_raw_profile', res);
  return res || jsonb_build_object('results', results);
end $$;
revoke all on function public.agent_submit_raw_profile(jsonb) from public;
grant execute on function public.agent_submit_raw_profile(jsonb) to anon, authenticated;

-- {"p": {"contact_id"?, "company_id"?, "profile_url"?, "status"? (text or list), "collected_from"?, "collected_to"?,
--        "latest_only"? (default true), "include_raw"? (default false), "limit"? (1-100, default 25), "offset"?,
--        "claim"? (default false)}}
-- claim: atomically take up to `limit` PENDING profiles (and PROCESSING ones claimed over an hour ago),
-- mark them PROCESSING and return them, so several workers can share the queue and resume after a crash.
create or replace function public.agent_get_raw_profiles(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  f jsonb := coalesce(p, '{}'::jsonb);
  lim integer;
  off integer;
  want_contact uuid; want_company uuid; want_url text; statuses text[];
  from_ts timestamptz; to_ts timestamptz;
  latest_only boolean := coalesce((f ->> 'latest_only')::boolean, true);
  include_raw boolean := coalesce((f ->> 'include_raw')::boolean, false);
  claim boolean := coalesce((f ->> 'claim')::boolean, false);
  total integer; out jsonb; ids uuid[];
begin
  begin
    lim := least(greatest(coalesce((f ->> 'limit')::integer, 25), 1), 100);
    off := greatest(coalesce((f ->> 'offset')::integer, 0), 0);
    want_contact := nullif(f ->> 'contact_id', '')::uuid;
    want_company := nullif(f ->> 'company_id', '')::uuid;
    from_ts := nullif(f ->> 'collected_from', '')::timestamptz;
    to_ts := nullif(f ->> 'collected_to', '')::timestamptz;
  exception when others then
    raise exception 'limit/offset must be numbers, ids UUIDs and dates ISO-8601' using errcode = '22023';
  end;
  want_url := agent_norm_url(f ->> 'profile_url');
  statuses := case jsonb_typeof(f -> 'status')
                when 'array' then (select array_agg(upper(s)) from jsonb_array_elements_text(f -> 'status') s)
                when 'string' then array[upper(f ->> 'status')] end;

  if claim then
    with picked as (
      select r.id from agent_raw_profiles r
       where r.is_latest
         and (r.processing_status = 'PENDING' or (r.processing_status = 'PROCESSING' and r.claimed_at < now() - interval '1 hour'))
         and (want_contact is null or r.contact_id = want_contact)
         and (want_company is null or r.company_id = want_company)
         and (want_url is null or agent_norm_url(r.profile_url) = want_url)
         and (from_ts is null or r.collected_at >= from_ts) and (to_ts is null or r.collected_at < to_ts)
       order by r.collected_at, r.id
       limit lim
       for update skip locked),
    taken as (
      update agent_raw_profiles r set processing_status = 'PROCESSING', claimed_at = now(),
             processing_attempts = r.processing_attempts + 1, updated_at = now()
        from picked where r.id = picked.id
      returning r.id)
    select array_agg(id) into ids from taken;
    insert into agent_raw_profile_events (raw_profile_id, agent_key_id, action, to_status)
    select unnest(coalesce(ids, '{}')), kid, 'CLAIMED', 'PROCESSING';
    select coalesce(jsonb_agg(agent_raw_profile_json(r, include_raw) order by r.collected_at, r.id), '[]'::jsonb) into out
      from agent_raw_profiles r where r.id = any(coalesce(ids, '{}'));
    insert into agent_activity (key_id, action, detail) values (kid, 'raw_profiles_claim', jsonb_build_object('count', jsonb_array_length(out)));
    return jsonb_build_object('claimed', jsonb_array_length(out), 'profiles', out);
  end if;

  select count(*) into total from agent_raw_profiles r
   where (not latest_only or r.is_latest)
     and (want_contact is null or r.contact_id = want_contact)
     and (want_company is null or r.company_id = want_company)
     and (want_url is null or agent_norm_url(r.profile_url) = want_url)
     and (statuses is null or r.processing_status = any(statuses))
     and (from_ts is null or r.collected_at >= from_ts) and (to_ts is null or r.collected_at < to_ts);
  select coalesce(jsonb_agg(agent_raw_profile_json(x, include_raw) order by x.collected_at desc, x.id), '[]'::jsonb) into out from (
    select r.* from agent_raw_profiles r
     where (not latest_only or r.is_latest)
       and (want_contact is null or r.contact_id = want_contact)
       and (want_company is null or r.company_id = want_company)
       and (want_url is null or agent_norm_url(r.profile_url) = want_url)
       and (statuses is null or r.processing_status = any(statuses))
       and (from_ts is null or r.collected_at >= from_ts) and (to_ts is null or r.collected_at < to_ts)
     order by r.collected_at desc, r.id
     limit lim offset off) x;
  insert into agent_activity (key_id, action, detail) values (kid, 'raw_profiles', jsonb_build_object('count', jsonb_array_length(out), 'offset', off));
  return jsonb_build_object('total', total, 'offset', off, 'limit', lim, 'has_more', off + jsonb_array_length(out) < total, 'profiles', out);
end $$;
revoke all on function public.agent_get_raw_profiles(jsonb) from public;
grant execute on function public.agent_get_raw_profiles(jsonb) to anon, authenticated;

-- {"p": {"ids": [...up to 100] | "id", "status": "PENDING"|"PROCESSING"|"PROCESSED"|"FAILED", "error"? (required for FAILED)}}
-- Allowed: PENDING->PROCESSING; PROCESSING->PROCESSED|FAILED|PENDING; FAILED->PENDING|PROCESSING; PROCESSED->PENDING.
create or replace function public.agent_update_raw_profile_status(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  target text := upper(coalesce(p ->> 'status', ''));
  err text := nullif(left(trim(coalesce(p ->> 'error', '')), 2000), '');
  ids jsonb := coalesce(p -> 'ids', case when p ? 'id' then jsonb_build_array(p -> 'id') end, '[]'::jsonb);
  v jsonb; rid uuid; r agent_raw_profiles; res jsonb; results jsonb := '[]'::jsonb;
  allowed boolean;
begin
  if target not in ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED') then
    raise exception 'status must be PENDING, PROCESSING, PROCESSED or FAILED' using errcode = '22023';
  end if;
  if target = 'FAILED' and err is null then raise exception 'error is required when status is FAILED' using errcode = '22023'; end if;
  if jsonb_typeof(ids) <> 'array' or jsonb_array_length(ids) = 0 then raise exception 'give id or ids' using errcode = '22023'; end if;
  if jsonb_array_length(ids) > 100 then raise exception 'at most 100 ids per call' using errcode = '54000'; end if;
  for v in select value from jsonb_array_elements(ids) loop
    begin
      rid := (v #>> '{}')::uuid;
    exception when others then
      results := results || jsonb_build_array(jsonb_build_object('id', v, 'status', 'REJECTED', 'error', 'not a UUID'));
      continue;
    end;
    select * into r from agent_raw_profiles where id = rid for update;
    if r.id is null then
      results := results || jsonb_build_array(jsonb_build_object('id', rid, 'status', 'REJECTED', 'error', 'not found'));
      continue;
    end if;
    if r.processing_status = target then
      results := results || jsonb_build_array(jsonb_build_object('id', rid, 'status', 'UNCHANGED', 'processing_status', target));
      continue;
    end if;
    allowed := (r.processing_status, target) in (('PENDING', 'PROCESSING'), ('PROCESSING', 'PROCESSED'), ('PROCESSING', 'FAILED'),
                                                 ('PROCESSING', 'PENDING'), ('FAILED', 'PENDING'), ('FAILED', 'PROCESSING'), ('PROCESSED', 'PENDING'));
    if not allowed then
      results := results || jsonb_build_array(jsonb_build_object('id', rid, 'status', 'REJECTED',
                   'error', format('cannot go from %s to %s', r.processing_status, target)));
      continue;
    end if;
    update agent_raw_profiles set
        processing_status = target,
        processing_error = case when target = 'FAILED' then err when target = 'PROCESSED' then null else processing_error end,
        processed_at = case when target = 'PROCESSED' then now() when target = 'PENDING' then null else processed_at end,
        claimed_at = case when target = 'PROCESSING' then now() when target = 'PENDING' then null else claimed_at end,
        processing_attempts = processing_attempts + case when target = 'PROCESSING' then 1 else 0 end,
        updated_at = now()
     where id = rid;
    insert into agent_raw_profile_events (raw_profile_id, agent_key_id, action, from_status, to_status, detail)
    values (rid, kid, 'STATUS', r.processing_status, target, case when err is not null then jsonb_build_object('error', err) else '{}'::jsonb end);
    results := results || jsonb_build_array(jsonb_build_object('id', rid, 'status', 'UPDATED', 'from', r.processing_status, 'to', target));
  end loop;
  res := jsonb_build_object('updated', (select count(*) from jsonb_array_elements(results) x where x ->> 'status' = 'UPDATED'),
                            'rejected', (select count(*) from jsonb_array_elements(results) x where x ->> 'status' = 'REJECTED'));
  insert into agent_activity (key_id, action, detail) values (kid, 'raw_profile_status', res || jsonb_build_object('to', target));
  return res || jsonb_build_object('results', results);
end $$;
revoke all on function public.agent_update_raw_profile_status(jsonb) from public;
grant execute on function public.agent_update_raw_profile_status(jsonb) to anon, authenticated;
