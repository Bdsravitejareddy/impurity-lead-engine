-- Each LinkedIn profile pasted into a contact page (clipboard capture), with its
-- state: QUEUED (seen, waiting), PROCESSING (saving), COMPLETED or FAILED.
create table if not exists public.clipboard_captures (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  status text not null default 'QUEUED' check (status in ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED')),
  part text not null check (part in ('PROFILE', 'SECTIONS', 'ABOUT')),
  roles integer not null default 0,
  education integer not null default 0,
  has_about boolean not null default false,
  content_hash text,
  error text,
  captured_by text not null default coalesce(auth.jwt() ->> 'email', 'team'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clipboard_captures_contact_idx on public.clipboard_captures (contact_id, created_at desc);

alter table public.clipboard_captures enable row level security;
revoke all on table public.clipboard_captures from anon;
grant select, insert, update on table public.clipboard_captures to authenticated;
grant all on table public.clipboard_captures to service_role;
drop policy if exists clipboard_captures_read on public.clipboard_captures;
create policy clipboard_captures_read on public.clipboard_captures for select to authenticated using (coalesce(public.is_team_member(), false));
drop policy if exists clipboard_captures_team_write on public.clipboard_captures;
create policy clipboard_captures_team_write on public.clipboard_captures for insert to authenticated with check (coalesce(public.is_team_member(), false));
drop policy if exists clipboard_captures_team_update on public.clipboard_captures;
create policy clipboard_captures_team_update on public.clipboard_captures for update to authenticated
  using (coalesce(public.is_team_member(), false)) with check (coalesce(public.is_team_member(), false));
