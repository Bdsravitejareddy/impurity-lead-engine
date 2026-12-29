-- A paste whose save was cut short (its tab reloaded or closed) is picked up
-- again after 1 minute instead of 3. Saves now take a few seconds.
create or replace function public.claim_clipboard_capture() returns public.clipboard_captures
language plpgsql security definer set search_path = public as $$
declare c clipboard_captures;
begin
  if not coalesce(is_team_member(), false) then return null; end if;
  -- A capture that has already had three tries and stalled again is given up (its copied text dropped).
  update clipboard_captures set status = 'FAILED', raw_text = null, error = coalesce(error, 'Gave up after 3 attempts'), updated_at = now()
   where status = 'PROCESSING' and attempts >= 3 and updated_at < now() - interval '1 minute';
  select * into c from clipboard_captures
   where (status = 'QUEUED' or (status = 'PROCESSING' and updated_at < now() - interval '1 minute'))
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
