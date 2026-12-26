-- Lets the agent check its own daily cap before submitting. The cap is a
-- rolling 24 hours of submit calls (contacts, drafts, touches) per key,
-- the same count agent_check_quota enforces.
create or replace function public.agent_usage() returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); used integer; cap integer; oldest timestamptz;
begin
  select daily_limit into cap from agent_keys where id = kid;
  select count(*), min(created_at) into used, oldest from agent_activity
   where key_id = kid and created_at > now() - interval '1 day' and action like 'submit%';
  return jsonb_build_object('used', used, 'limit', cap, 'remaining', greatest(cap - used, 0),
    'window', 'rolling 24 hours', 'next_slot_frees_at', case when used >= cap then oldest + interval '1 day' end,
    'pending_review', (select count(*) from agent_submissions where key_id = kid and status = 'PENDING'),
    'approved_unsent_drafts', (select count(*) from agent_submissions where kind = 'DRAFT' and status = 'APPROVED' and sent_at is null));
end $$;
revoke all on function public.agent_usage() from public;
grant execute on function public.agent_usage() to anon, authenticated;
