-- Send queue: approved LinkedIn drafts that Ravi sends by hand at suggested,
-- human-paced times. Each send and reply is logged against its draft so the
-- daily outreach report can learn which times and wording get replies.

alter table public.contact_touches add column if not exists submission_id uuid references public.agent_submissions(id) on delete set null;
create index if not exists contact_touches_submission_idx on public.contact_touches (submission_id) where submission_id is not null;

-- Approved drafts not sent yet, plus sent ones still waiting for a reply (30 days).
create or replace function public.team_send_queue() returns jsonb
language plpgsql security definer set search_path = public as $$
declare out jsonb;
begin
  if not coalesce(is_team_member(), false) then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(row order by row ->> 'approved_at'), '[]'::jsonb) into out from (
    select jsonb_build_object(
             'submission_id', s.id, 'contact_id', ct.id, 'name', coalesce(ct.display_name, s.person_name),
             'title', ct.title, 'linkedin_url', coalesce(ct.profile_url, s.payload ->> 'linkedin_url'),
             'company', coalesce(co.legal_name, co.normalized_name), 'country', co.country, 'region', co.region,
             'channel', s.payload ->> 'channel', 'linkedin_type', coalesce(s.payload ->> 'linkedin_type', 'NOTE'),
             'body', s.payload ->> 'body', 'subject', s.payload ->> 'subject',
             'approved_at', s.reviewed_at, 'sent_at', s.sent_at,
             'reply', (select t.outcome from contact_touches t where t.contact_id = ct.id and t.direction = 'INBOUND'
                        and t.occurred_at >= s.sent_at order by t.occurred_at desc limit 1)) as row
      from agent_submissions s
      left join contacts ct on ct.id = s.contact_id
      left join companies c0 on c0.id = coalesce(ct.company_id, s.company_id)
      left join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
     where s.kind = 'DRAFT' and s.status = 'APPROVED'
       and (s.sent_at is null or s.sent_at > now() - interval '30 days')
  ) q;
  return out;
end $$;
revoke all on function public.team_send_queue() from public;
grant execute on function public.team_send_queue() to authenticated;

-- Log what happened to a queued draft: SENT (outbound) or a reply outcome
-- (REPLIED, MEETING_BOOKED, NOT_INTERESTED, NO_REPLY, WRONG_PERSON; inbound).
create or replace function public.team_log_send(p_submission_id uuid, p_outcome text default 'SENT', p_occurred_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s agent_submissions;
  outcome text := upper(coalesce(p_outcome, 'SENT'));
  pkey text;
  tid uuid;
  at timestamptz := coalesce(p_occurred_at, now());
begin
  if not coalesce(is_team_member(), false) then
    raise exception 'only team members can log sends' using errcode = '42501';
  end if;
  if outcome not in ('SENT', 'REPLIED', 'MEETING_BOOKED', 'NOT_INTERESTED', 'NO_REPLY', 'WRONG_PERSON') then
    raise exception 'unknown outcome %', outcome using errcode = '22023';
  end if;
  select * into s from agent_submissions where id = p_submission_id and kind = 'DRAFT' and status = 'APPROVED';
  if s.id is null or s.contact_id is null then
    raise exception 'no approved draft with a contact for %', p_submission_id using errcode = '22023';
  end if;
  select agent_norm(coalesce(c.legal_name, c.normalized_name)) || '|' || agent_norm(m.canonical_name) into pkey
    from opportunities o join companies c on c.id = o.company_id join molecules m on m.id = o.molecule_id
   where o.id = s.opportunity_id;
  insert into contact_touches (contact_id, pipeline_key, channel, direction, outcome, notes, occurred_at, submission_id)
  values (s.contact_id, pkey, upper(coalesce(s.payload ->> 'channel', 'LINKEDIN')),
          case when outcome = 'SENT' then 'OUTBOUND' else 'INBOUND' end, outcome,
          case when outcome = 'SENT' then 'Sent from the send queue (' || coalesce(s.payload ->> 'linkedin_type', 'NOTE') || ')' end,
          at, s.id)
  returning id into tid;
  if outcome = 'SENT' then update agent_submissions set sent_at = at where id = s.id and sent_at is null; end if;
  return jsonb_build_object('touch_id', tid);
end $$;
revoke all on function public.team_log_send(uuid, text, timestamptz) from public;
grant execute on function public.team_log_send(uuid, text, timestamptz) to authenticated;
