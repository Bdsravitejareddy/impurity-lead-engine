-- Approving a suggestion overrules older pending suggestions for the same thing,
-- so stale ones never need a separate decision:
--   * Instinct submissions: same kind and same person (profile updates vs flags
--     kept apart; new people matched by company + name).
--   * Data fixes: same kind and same company / person (email fixes per address).
--   * A move or wrong-company decision on a person also closes older ones of the
--     other type (LEFT_COMPANY flag <-> CONTACT_WRONG_COMPANY fix).
-- Only older suggestions are closed; a newer one stays for review.

do $$ begin
  if not exists (select 1 from pg_proc where proname = 'review_agent_submission_v2' and pronamespace = 'public'::regnamespace) then
    alter function public.review_agent_submission(uuid, boolean, text) rename to review_agent_submission_v2;
  end if;
  if not exists (select 1 from pg_proc where proname = 'review_data_issue_v1' and pronamespace = 'public'::regnamespace) then
    alter function public.review_data_issue(uuid, boolean, text) rename to review_data_issue_v1;
  end if;
end $$;
revoke all on function public.review_agent_submission_v2(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.review_data_issue_v1(uuid, boolean, text) from public, anon, authenticated;

-- Close older pending suggestions about the same person (or company).
create or replace function public.supersede_older_suggestions(
  p_kind text, p_is_flag boolean, p_contact uuid, p_company uuid, p_person text,
  p_issue_kind text, p_issue_value text, p_before timestamptz, p_keep uuid, p_by text
) returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; k int; moves boolean;
  note text := 'Overruled by a later suggestion you approved';
begin
  -- Instinct submissions of the same kind for the same person.
  if p_kind is not null then
    update agent_submissions o set status = 'REJECTED', reviewed_at = now(), reviewed_by = p_by, review_note = note
     where o.status = 'PENDING' and o.id <> p_keep and o.kind = p_kind and o.created_at < p_before
       and case p_kind
             when 'PROFILE' then o.contact_id = p_contact and (o.payload ? 'flag') = p_is_flag
             when 'DRAFT'   then o.contact_id = p_contact
             when 'CONTACT' then o.company_id is not distinct from p_company and lower(trim(o.person_name)) = lower(trim(p_person))
             else false end;
    get diagnostics k = row_count; n := n + k;
  end if;
  -- Data fixes of the same kind for the same company / person.
  if p_issue_kind is not null then
    update data_issues o set status = 'DISMISSED', resolved_at = now(), resolved_by = p_by, updated_at = now(),
           detail = concat_ws(' · ', nullif(o.detail, ''), note)
     where o.status in ('OPEN', 'PROPOSED') and o.id <> p_keep and o.kind = p_issue_kind and o.created_at < p_before
       and case
             when p_issue_kind = 'CONTACT_EMAIL' then o.contact_id = p_contact and o.current_value is not distinct from p_issue_value
             when p_issue_kind = 'CONTACT_WRONG_COMPANY' then o.contact_id = p_contact
             when p_issue_kind in ('COMPANY_NAME', 'COMPANY_DOMAIN', 'COMPANY_COUNTRY', 'DUPLICATE_COMPANY') then o.company_id = p_company and o.contact_id is null
             else false end;
    get diagnostics k = row_count; n := n + k;
  end if;
  -- A decision about where a person works closes older ones of the other type.
  moves := (p_kind = 'PROFILE' and p_is_flag) or p_issue_kind = 'CONTACT_WRONG_COMPANY';
  if moves and p_contact is not null then
    update data_issues o set status = 'DISMISSED', resolved_at = now(), resolved_by = p_by, updated_at = now(),
           detail = concat_ws(' · ', nullif(o.detail, ''), note)
     where p_kind = 'PROFILE' and o.status in ('OPEN', 'PROPOSED') and o.kind = 'CONTACT_WRONG_COMPANY'
       and o.contact_id = p_contact and o.created_at < p_before;
    get diagnostics k = row_count; n := n + k;
    update agent_submissions o set status = 'REJECTED', reviewed_at = now(), reviewed_by = p_by, review_note = note
     where p_issue_kind = 'CONTACT_WRONG_COMPANY' and o.status = 'PENDING' and o.kind = 'PROFILE' and o.payload ? 'flag'
       and o.contact_id = p_contact and o.created_at < p_before;
    get diagnostics k = row_count; n := n + k;
  end if;
  return n;
end $$;
revoke all on function public.supersede_older_suggestions(text, boolean, uuid, uuid, text, text, text, timestamptz, uuid, text) from public, anon, authenticated;

create or replace function public.review_agent_submission(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s agent_submissions; out jsonb; n int;
begin
  if not coalesce(is_team_member(), false) then raise exception 'Only team members can review agent submissions' using errcode = '42501'; end if;
  select * into s from agent_submissions where id = p_id;
  out := review_agent_submission_v2(p_id, p_approve, p_note);
  if p_approve and s.id is not null then
    n := supersede_older_suggestions(s.kind, s.payload ? 'flag', s.contact_id, s.company_id, s.person_name,
                                     null, null, s.created_at, s.id, coalesce(auth.jwt() ->> 'email', 'team'));
    out := out || jsonb_build_object('overruled', n);
  end if;
  return out;
end $$;
revoke all on function public.review_agent_submission(uuid, boolean, text) from public, anon;
grant execute on function public.review_agent_submission(uuid, boolean, text) to authenticated;

create or replace function public.review_data_issue(p_id uuid, p_approve boolean, p_proposed_value text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d data_issues; out jsonb; n int;
begin
  if not coalesce(is_team_member(), false) then raise exception 'Only team members can review data issues' using errcode = '42501'; end if;
  select * into d from data_issues where id = p_id;
  if d.id is null or d.status not in ('OPEN', 'PROPOSED') then raise exception 'issue not found or already resolved' using errcode = '22023'; end if;
  out := review_data_issue_v1(p_id, p_approve, p_proposed_value);
  if p_approve then
    n := supersede_older_suggestions(null, null, d.contact_id, d.company_id, null,
                                     d.kind, d.current_value, d.created_at, d.id, coalesce(auth.jwt() ->> 'email', 'team'));
    out := out || jsonb_build_object('overruled', n);
  end if;
  return out;
end $$;
revoke all on function public.review_data_issue(uuid, boolean, text) from public, anon;
grant execute on function public.review_data_issue(uuid, boolean, text) to authenticated;
