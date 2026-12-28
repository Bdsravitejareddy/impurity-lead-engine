-- Clipboard captures become a queue: a paste is stored (QUEUED) and saved in the
-- background by any open dashboard tab of a team member, so you can paste
-- several profiles in a row without waiting. Conflicts found while saving
-- (e.g. a different current title or company) are kept with the capture.
alter table public.clipboard_captures add column if not exists raw_text text;
alter table public.clipboard_captures add column if not exists source_url text;
alter table public.clipboard_captures add column if not exists conflicts jsonb not null default '[]'::jsonb;
alter table public.clipboard_captures add column if not exists attempts integer not null default 0;
alter table public.clipboard_captures drop constraint if exists clipboard_captures_part_check;
alter table public.clipboard_captures add constraint clipboard_captures_part_check check (part in ('PROFILE', 'SECTIONS', 'ABOUT'));
create index if not exists clipboard_captures_queue_idx on public.clipboard_captures (status, created_at) where status in ('QUEUED', 'PROCESSING');

-- Claim the oldest waiting capture (or one stuck in PROCESSING for 3 minutes,
-- e.g. its tab was closed). Two tabs never get the same one.
create or replace function public.claim_clipboard_capture() returns public.clipboard_captures
language plpgsql security definer set search_path = public as $$
declare c clipboard_captures;
begin
  if not coalesce(is_team_member(), false) then return null; end if;
  -- A capture that has already had three tries and stalled again is given up (its copied text dropped).
  update clipboard_captures set status = 'FAILED', raw_text = null, error = coalesce(error, 'Gave up after 3 attempts'), updated_at = now()
   where status = 'PROCESSING' and attempts >= 3 and updated_at < now() - interval '3 minutes';
  select * into c from clipboard_captures
   where (status = 'QUEUED' or (status = 'PROCESSING' and updated_at < now() - interval '3 minutes'))
     and attempts < 3
   order by created_at
   limit 1
   for update skip locked;
  if c.id is null then return null; end if;
  update clipboard_captures set status = 'PROCESSING', attempts = attempts + 1, updated_at = now()
   where id = c.id returning * into c;
  return c;
end $$;
revoke all on function public.claim_clipboard_capture() from public, anon;
grant execute on function public.claim_clipboard_capture() to authenticated;

