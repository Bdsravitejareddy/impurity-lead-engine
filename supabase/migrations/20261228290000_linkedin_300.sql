-- LinkedIn messages are kept short: a connection note and a first message are
-- both 300 characters or fewer (messages were allowed 1500).
-- Outreach drafts from the agent must not name SVAK, and LinkedIn drafts can be
-- a connection note or a message once connected (300 characters each).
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
  li_max integer;
begin
  perform agent_check_quota(kid);
  if channel not in ('EMAIL','LINKEDIN') then raise exception 'channel must be EMAIL or LINKEDIN' using errcode = '22023'; end if;
  if length(body) < 20 then raise exception 'body is required' using errcode = '22023'; end if;
  if channel = 'EMAIL' and (length(body) > 4000 or length(coalesce(p ->> 'subject', '')) < 3) then
    raise exception 'email drafts need a subject and a body under 4000 characters' using errcode = '22023';
  end if;
  -- Outreach never names SVAK: it opens a conversation about how they source, not a pitch.
  if (coalesce(p ->> 'subject', '') || ' ' || body) ~* 'svak' then
    raise exception 'Drafts must not mention SVAK' using errcode = '22023';
  end if;
  -- LinkedIn: a connection NOTE or a MESSAGE once connected, both 300 characters or fewer.
  if channel = 'LINKEDIN' then
    if upper(coalesce(p ->> 'linkedin_type', 'NOTE')) not in ('NOTE','MESSAGE') then
      raise exception 'linkedin_type must be NOTE or MESSAGE' using errcode = '22023';
    end if;
    li_max := 300;
    if length(body) > li_max then
      raise exception 'LinkedIn notes and messages must be 300 characters or fewer' using errcode = '22023';
    end if;
  end if;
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
          p || jsonb_build_object('channel', channel, 'linkedin_type', (case when channel = 'LINKEDIN' then upper(coalesce(p ->> 'linkedin_type', 'NOTE')) end))) returning id into sid;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_draft', jsonb_build_object('submission_id', sid, 'channel', channel));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING');
end $$;
