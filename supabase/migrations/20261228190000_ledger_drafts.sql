-- The ledger also lists drafts (type, length, lead, sent or not), so a re-run
-- does not write a second note or message for the same person.
create or replace function public.agent_ledger(p_days integer default 90) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid; out jsonb;
begin
  if coalesce(is_team_member(), false) then kid := null; else kid := agent_key(); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'submission_id', s.id, 'kind', s.kind, 'status', s.status, 'name', coalesce(ct.display_name, s.person_name),
           'company', coalesce(co.legal_name, co.normalized_name), 'contact_id', s.contact_id,
           'title', coalesce(ct.title, s.payload ->> 'title'), 'linkedin_url', coalesce(ct.profile_url, s.payload ->> 'linkedin_url'),
           'has_email', coalesce(ct.primary_email, s.payload ->> 'email') is not null,
           'changed', s.payload -> 'changed', 'review_note', s.review_note,
           'complete', s.kind <> 'DRAFT' and ct.id is not null and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) = 0,
           'channel', s.payload ->> 'channel', 'linkedin_type', s.payload ->> 'linkedin_type',
           'body_length', length(s.payload ->> 'body'), 'sent_at', s.sent_at,
           'opportunity_id', s.opportunity_id, 'molecule', m.canonical_name,
           'submitted_at', s.created_at, 'reviewed_at', s.reviewed_at) order by coalesce(s.reviewed_at, s.created_at) desc), '[]'::jsonb)
    into out
    from agent_submissions s
    left join contacts ct on ct.id = s.contact_id
    left join companies c0 on c0.id = coalesce(ct.company_id, s.company_id)
    left join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
    left join opportunities o on o.id = s.opportunity_id
    left join molecules m on m.id = o.molecule_id
   where s.kind in ('CONTACT', 'PROFILE', 'DRAFT') and (kid is null or s.key_id = kid)
     and s.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 90), 1), 365));
  if kid is not null then
    insert into agent_activity (key_id, action, detail) values (kid, 'ledger', jsonb_build_object('count', jsonb_array_length(out)));
  end if;
  return out;
end $$;
