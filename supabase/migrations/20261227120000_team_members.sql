-- Only team members can save. Email confirmation is off and the public API
-- allows sign-ups, so anyone could create an account; such accounts (and
-- anonymous guests, and the shared Guest account) are read-only.
--
-- team_members lists who may write. It is seeded with every real account
-- that exists today (not anonymous, not the shared guest). New sign-ups are
-- NOT added. To add a teammate after they first sign in:
--   insert into public.team_members (user_id, email)
--   select id, email from auth.users where lower(email) = lower('name@company.com');
create table if not exists public.team_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  added_at timestamptz not null default now()
);
alter table public.team_members enable row level security;
revoke all on table public.team_members from anon, authenticated;
grant select on table public.team_members to authenticated;
grant all on table public.team_members to service_role;
drop policy if exists team_members_self_read on public.team_members;
create policy team_members_self_read on public.team_members for select to authenticated using (user_id = auth.uid());

insert into public.team_members (user_id, email)
select u.id, u.email
from auth.users u
where u.email is not null
  and coalesce(u.is_anonymous, false) = false
  and lower(u.email) <> 'guest@svak-intelligence.pages.dev'
on conflict (user_id) do nothing;

create or replace function public.is_team_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.team_members m where m.user_id = auth.uid())
$$;
revoke all on function public.is_team_member() from public;
grant execute on function public.is_team_member() to authenticated;

-- Every write policy already requires "not public.is_guest()", so redefining
-- it here makes anyone outside team_members read-only everywhere at once.
create or replace function public.is_guest()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select not public.is_team_member()
$$;
grant execute on function public.is_guest() to authenticated;
