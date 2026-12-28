-- Dashboard usage: sessions, page views, time on each page and clicks, so the
-- team can see how the dashboard is used. A visitor is the signed-in account
-- when there is one, otherwise their IP address. Only team members can read it.
-- Events older than 180 days are deleted.

create table if not exists public.usage_sessions (
  id uuid primary key,
  user_id uuid,
  ip inet,
  user_agent text,
  entry_path text,
  last_path text,
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  page_views integer not null default 0,
  clicks integer not null default 0,
  active_ms bigint not null default 0
);
create index if not exists usage_sessions_started_idx on public.usage_sessions (started_at desc);
create index if not exists usage_sessions_ip_idx on public.usage_sessions (ip);

create table if not exists public.usage_events (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.usage_sessions (id) on delete cascade,
  user_id uuid,
  ip inet,
  kind text not null check (kind in ('PAGE_VIEW', 'PAGE_TIME', 'CLICK')),
  path text,
  label text,
  duration_ms integer,
  occurred_at timestamptz not null default now()
);
create index if not exists usage_events_session_idx on public.usage_events (session_id, occurred_at);
create index if not exists usage_events_time_idx on public.usage_events (occurred_at);
create index if not exists usage_events_ip_time_idx on public.usage_events (ip, occurred_at);

alter table public.usage_sessions enable row level security;
alter table public.usage_events enable row level security;
revoke all on table public.usage_sessions from anon, authenticated;
revoke all on table public.usage_events from anon, authenticated;
grant select on table public.usage_sessions to authenticated;
grant select on table public.usage_events to authenticated;
grant all on table public.usage_sessions to service_role;
grant all on table public.usage_events to service_role;
drop policy if exists usage_sessions_team_read on public.usage_sessions;
create policy usage_sessions_team_read on public.usage_sessions for select to authenticated using (coalesce(public.is_team_member(), false));
drop policy if exists usage_events_team_read on public.usage_events;
create policy usage_events_team_read on public.usage_events for select to authenticated using (coalesce(public.is_team_member(), false));

-- The caller's IP, from the headers the API gateway adds.
create or replace function public.request_ip() returns inet
language plpgsql stable set search_path = public as $$
declare h json; v text;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  v := coalesce(h ->> 'cf-connecting-ip', split_part(coalesce(h ->> 'x-forwarded-for', ''), ',', 1), h ->> 'x-real-ip');
  return nullif(trim(v), '')::inet;
exception when others then return null;
end $$;
revoke all on function public.request_ip() from public, anon, authenticated;

-- Record a batch of events for one browser session (at most 100 per call).
-- events: [{kind, path, label, ms, t}] with t an ISO time.
create or replace function public.log_usage(p_session uuid, p_events jsonb, p_user_agent text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_ip inet := request_ip();
  v_user uuid := auth.uid();
  v_events jsonb;
begin
  if p_session is null or jsonb_typeof(p_events) <> 'array' then return; end if;
  -- Limit what one address can send in an hour (the dashboard sends far less).
  if v_ip is not null and (select count(*) from usage_events where ip = v_ip and occurred_at > now() - interval '1 hour') > 3000 then return; end if;
  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_events
    from (select e from jsonb_array_elements(p_events) e
           where e ->> 'kind' in ('PAGE_VIEW', 'PAGE_TIME', 'CLICK') limit 100) x;

  insert into usage_sessions (id, user_id, ip, user_agent, entry_path, last_path)
  values (p_session, v_user, v_ip, left(p_user_agent, 300),
          left((select e ->> 'path' from jsonb_array_elements(v_events) e where e ->> 'kind' = 'PAGE_VIEW' limit 1), 200), null)
  on conflict (id) do update set
    user_id = coalesce(usage_sessions.user_id, excluded.user_id),
    ip = coalesce(excluded.ip, usage_sessions.ip),
    last_seen_at = now();

  insert into usage_events (session_id, user_id, ip, kind, path, label, duration_ms, occurred_at)
  select p_session, v_user, v_ip, e ->> 'kind', left(e ->> 'path', 200), left(e ->> 'label', 120),
         case when e ->> 'kind' = 'PAGE_TIME' then least(greatest(coalesce((e ->> 'ms')::numeric, 0), 0), 3600000)::integer end,
         case when (e ->> 't') ~ '^\d{4}-\d{2}-\d{2}T' then least(now(), greatest(now() - interval '1 day', (e ->> 't')::timestamptz)) else now() end
    from jsonb_array_elements(v_events) e;

  update usage_sessions s set
    page_views = s.page_views + (select count(*) from jsonb_array_elements(v_events) e where e ->> 'kind' = 'PAGE_VIEW'),
    clicks = s.clicks + (select count(*) from jsonb_array_elements(v_events) e where e ->> 'kind' = 'CLICK'),
    active_ms = s.active_ms + coalesce((select sum(least(greatest(coalesce((e ->> 'ms')::numeric, 0), 0), 3600000)) from jsonb_array_elements(v_events) e where e ->> 'kind' = 'PAGE_TIME'), 0)::bigint,
    last_path = coalesce(left((select e ->> 'path' from jsonb_array_elements(v_events) e where e ->> 'kind' = 'PAGE_VIEW' order by e ->> 't' desc nulls last limit 1), 200), s.last_path),
    started_at = least(s.started_at, coalesce((select min(occurred_at) from usage_events where session_id = p_session), s.started_at)),
    last_seen_at = now()
   where s.id = p_session;

  -- Now and then, drop events older than 180 days.
  if random() < 0.01 then
    delete from usage_events where occurred_at < now() - interval '180 days';
    delete from usage_sessions where last_seen_at < now() - interval '180 days';
  end if;
end $$;
revoke all on function public.log_usage(uuid, jsonb, text) from public;
grant execute on function public.log_usage(uuid, jsonb, text) to anon, authenticated;

-- Usage report for the last p_days days (team members only).
create or replace function public.usage_report(p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = public, auth as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 180)));
declare result jsonb;
begin
  if not coalesce(is_team_member(), false) then return null; end if;
  with s as (
    select us.*, nullif(u.email, '') as email,
           coalesce(nullif(u.email, ''), host(us.ip), 'unknown') as visitor,
           extract(epoch from (us.last_seen_at - us.started_at)) * 1000 as span_ms
      from usage_sessions us left join auth.users u on u.id = us.user_id
     where us.started_at >= since
  ),
  ev as (select e.* from usage_events e join s on s.id = e.session_id where e.occurred_at >= since),
  pages as (
    select regexp_replace(path, '^/(contacts|opportunities|molecules)/.+$', '/\1/…') as page,
           count(*) filter (where kind = 'PAGE_VIEW') as views,
           coalesce(sum(duration_ms) filter (where kind = 'PAGE_TIME'), 0) as total_ms,
           count(distinct session_id) as sessions
      from ev where kind in ('PAGE_VIEW', 'PAGE_TIME') group by 1
  )
  select jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 30), 180)),
    'totals', (select jsonb_build_object(
        'visitors', count(distinct visitor), 'sessions', count(*),
        'page_views', coalesce(sum(page_views), 0), 'clicks', coalesce(sum(clicks), 0),
        'active_ms', coalesce(sum(active_ms), 0),
        'avg_session_ms', coalesce(round(avg(greatest(active_ms, 0))), 0),
        'pages_per_session', coalesce(round(avg(page_views)::numeric, 1), 0),
        'single_page_share', coalesce(round(100.0 * count(*) filter (where page_views <= 1) / nullif(count(*), 0)), 0)) from s),
    'visitors', coalesce((select jsonb_agg(v order by v->>'last_seen' desc) from (
        select jsonb_build_object('visitor', visitor, 'signed_in', bool_or(email is not null),
          'ips', (select jsonb_agg(distinct host(x.ip)) from s x where x.visitor = s.visitor and x.ip is not null),
          'sessions', count(*), 'page_views', sum(page_views), 'clicks', sum(clicks), 'active_ms', sum(active_ms),
          'first_seen', min(started_at), 'last_seen', max(last_seen_at)) v
        from s group by visitor) t), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(jsonb_build_object('page', page, 'views', views, 'sessions', sessions, 'total_ms', total_ms,
          'avg_ms', case when views > 0 then round(total_ms::numeric / views) else 0 end) order by views desc) from pages where page is not null), '[]'::jsonb),
    'clicks', coalesce((select jsonb_agg(jsonb_build_object('label', label, 'page', page, 'count', n) order by n desc) from (
        select label, regexp_replace(path, '^/(contacts|opportunities|molecules)/.+$', '/\1/…') as page, count(*) as n
          from ev where kind = 'CLICK' and label is not null group by 1, 2 order by 3 desc limit 25) t), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(d order by d->>'day') from (
        select jsonb_build_object('day', to_char(started_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD'), 'sessions', count(*),
          'visitors', count(distinct visitor), 'active_ms', sum(active_ms)) d
          from s group by to_char(started_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')) t), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(x order by x->>'started_at' desc) from (
        select jsonb_build_object('id', s.id, 'visitor', s.visitor, 'ip', host(s.ip), 'device', s.user_agent,
          'started_at', s.started_at, 'last_seen_at', s.last_seen_at, 'active_ms', s.active_ms,
          'page_views', s.page_views, 'clicks', s.clicks,
          'journey', (select jsonb_agg(jsonb_build_object('kind', e.kind, 'path', e.path, 'label', e.label, 'ms', e.duration_ms, 't', e.occurred_at) order by e.occurred_at, e.id)
                        from (select * from ev where ev.session_id = s.id order by occurred_at, id limit 200) e)) x
          from s order by s.started_at desc limit 40) t), '[]'::jsonb)
  ) into result;
  return result;
end $$;
revoke all on function public.usage_report(integer) from public, anon;
grant execute on function public.usage_report(integer) to authenticated;
