-- Domestic (India) vs international companies, so outreach can start abroad.
-- Stored countries are rare, so the rule also reads the website and the name:
-- India when the country says so, the domain ends in .in, the legal name is a
-- "Pvt Ltd"/"Private Limited", or the company is a known Indian pharma group.
-- A US arm of an Indian group (CIPLA USA) counts as domestic: its decision
-- makers usually sit in India.
create or replace function public.company_region(p_legal_name text, p_normalized_name text, p_domain text, p_country text)
returns text language sql immutable set search_path = '' as $$
  select case
    when lower(coalesce(p_country, '')) in ('india', 'in', 'ind') then 'DOMESTIC'
    when coalesce(p_country, '') <> '' then 'INTERNATIONAL'
    when lower(coalesce(p_domain, '')) ~ '\.(co\.|net\.|org\.)?in$' then 'DOMESTIC'
    when coalesce(p_legal_name, '') ~* '\m(pvt|private)\M\.?\s*(ltd|limited)' then 'DOMESTIC'
    when lower(coalesce(p_normalized_name, p_legal_name, '')) ~ ('^(sun|cipla|lupin|dr\.? ?reddy|aurobindo|zydus|cadila|torrent|glenmark|alkem|hetero|msn|laurus|granules|natco|divi|ajanta|alembic|unichem|macleods|intas|biocon|mankind|ipca|jubilant|strides|wockhardt|piramal|indoco|eugia|aragen|emcure|micro labs|shilpa|gland|hikal|neuland|solara|sequent|suven|marksans|jb chemicals|eris|apitoria|usv|caplin|centaur|dishman|cohance|concord biotech|aarti|bdr|ind swift|umedica|optimus|srikem|sms pharma|lee pharma|vamsi)([^a-z]|$)') then 'DOMESTIC'
    else 'INTERNATIONAL'
  end
$$;

alter table public.companies
  add column if not exists region text generated always as
    (public.company_region(legal_name, normalized_name, domain, country)) stored;

-- The agent can ask for one market at a time: {"p_region": "INTERNATIONAL"} or "DOMESTIC".
drop function if exists public.agent_jobs(integer, integer);
create or replace function public.agent_jobs(p_limit integer default 25, p_offset integer default 0, p_region text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb; total integer; lim integer := least(greatest(coalesce(p_limit, 25), 1), 100); off integer := greatest(coalesce(p_offset, 0), 0); want text := nullif(upper(trim(coalesce(p_region, ''))), '');
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, c.id as company_id,
           coalesce(c.legal_name, c.normalized_name) as company,
           coalesce(c.domain, (select split_part(ct.primary_email, '@', 2) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                                and split_part(ct.primary_email, '@', 2) !~* '(gmail|yahoo|hotmail|outlook)\.' group by 1 order by count(*) desc limit 1)) as domain,
           c.domain is null as domain_unconfirmed, c.country, c.region,
           m.canonical_name as molecule, o.score, o.priority, o.rationale,
           o.likely_need_type as likely_needs, o.decision_maker_role as target_roles, o.last_signal_at,
           (select coalesce(jsonb_agg(jsonb_build_object('contact_id', ct.id, 'name', ct.display_name, 'name_key', ct.normalized_name,
                     'title', ct.title, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
                     'linkedin', ct.profile_url)), '[]'::jsonb)
              from contacts ct where ct.company_id = c.id
               and ct.merged_into_contact_id is null and ct.hidden_reason is null) as known_contacts,
           (select coalesce(jsonb_agg(s.person_name), '[]'::jsonb) from agent_submissions s
             where s.company_id = c.id and s.kind = 'CONTACT' and s.status = 'PENDING') as already_submitted,
           (select coalesce(jsonb_agg(jsonb_build_object('job_id', t.id, 'missing', t.missing_dimension,
                     'intent', t.search_intent)), '[]'::jsonb)
              from targeted_research_jobs t where t.opportunity_id = o.id and t.status in ('QUEUED','RUNNING')) as open_research
      from opportunities o
      join companies c0 on c0.id = o.company_id
      join companies c on c.id = coalesce(c0.merged_into_company_id, c0.id)
      join molecules m on m.id = o.molecule_id
     where o.priority in ('HOT','HIGH') and o.status <> 'dismissed' and (want is null or c.region = want)
     order by (select count(*) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                 and ct.merged_into_contact_id is null and ct.hidden_reason is null),
              o.score desc, o.last_signal_at desc nulls last
     limit lim offset off) j;
  select count(*) into total from opportunities o
    join companies c0 on c0.id = o.company_id join companies c on c.id = coalesce(c0.merged_into_company_id, c0.id)
   where o.priority in ('HOT','HIGH') and o.status <> 'dismissed' and (want is null or c.region = want);
  out := jsonb_build_object('region', coalesce(want, 'ALL'), 'total', total, 'offset', off, 'limit', lim, 'has_more', off + jsonb_array_length(out) < total, 'jobs', out);
  insert into agent_activity (key_id, action, detail) values (kid, 'jobs', jsonb_build_object('count', jsonb_array_length(out -> 'jobs'), 'offset', off));
  return out;
end $$;

revoke all on function public.agent_jobs(integer, integer, text) from public;
grant execute on function public.agent_jobs(integer, integer, text) to anon, authenticated;

-- The agent can read back what it submitted and how each was reviewed.
create or replace function public.agent_my_submissions(p_days integer default 14) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('submission_id', s.id, 'kind', s.kind, 'name', s.person_name,
           'channel', s.payload ->> 'channel', 'linkedin_type', s.payload ->> 'linkedin_type',
           'body_length', length(s.payload ->> 'body'), 'status', s.status, 'review_note', s.review_note,
           'reviewed_at', s.reviewed_at, 'contact_id', s.contact_id, 'sent_at', s.sent_at, 'created_at', s.created_at)
           order by s.created_at desc), '[]'::jsonb) into out
    from agent_submissions s
   where s.key_id = kid and s.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 14), 1), 90));
  insert into agent_activity (key_id, action, detail) values (kid, 'my_submissions', jsonb_build_object('count', jsonb_array_length(out)));
  return out;
end $$;
revoke all on function public.agent_my_submissions(integer) from public;
grant execute on function public.agent_my_submissions(integer) to anon, authenticated;
