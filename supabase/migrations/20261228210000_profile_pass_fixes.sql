-- Fixes from Instinct's first profile pass.

-- 1) A company's website is never guessed from a university, government or
--    webmail address (HERITAGE PHARMS INC got mail.polimi.it), and the email
--    domain must carry the company's first word.
create or replace function public.agent_company_email_domain(p_domain text, p_company text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_domain, '') <> ''
     and lower(p_domain) !~ '(\.edu$|\.edu\.|\.ac\.|\.gov$|\.gov\.|\.mil$|univ|uni-|polimi|student|alumni|gmail|googlemail|yahoo|hotmail|outlook|live\.|icloud|proton|aol\.|gmx\.|qq\.com|163\.com|126\.com|rediffmail|mail\.ru|yandex)'
     and position(split_part(regexp_replace(lower(coalesce(p_company, '')), '^(dr|the|st)\s+', ''), ' ', 1)
                  in replace(lower(p_domain), '-', '')) > 0
     and length(split_part(regexp_replace(lower(coalesce(p_company, '')), '^(dr|the|st)\s+', ''), ' ', 1)) >= 3
$$;

-- 2) A garbled source name. The crawler now only replaces a name with a fuller
--    one that keeps all its words, so this correction sticks.
update public.companies set legal_name = 'Alkaloid AD Skopje', country = coalesce(country, 'North Macedonia')
 where id = '7ec7cb21-f928-56da-b9ea-fd8da90d0a0d' and legal_name = '4Quality Control Pharmaceuticals ALKALOID AD';

-- 3) The profile queue puts analytical, QC, quality and regulatory people first,
--    then people with no title yet (often paper authors on the lead's
--    molecule), then everyone else; within that, best leads first.
create or replace function public.agent_role_rank(p_title text, p_department text) returns integer
language sql immutable set search_path = '' as $$
  select case
    when coalesce(p_title, '') || ' ' || coalesce(p_department, '') ~* '(analyt|\mqc\M|\mqa\M|quality|regulat|\mcmc\M|impurit|stabilit|method|chromatog|spectro|toxicolog|r ?& ?d|research|development|formulation|scientist|chemist)' then 0
    when coalesce(trim(p_title), '') = '' then 1
    else 2 end
$$;

create or replace function public.agent_profile_queue(p_limit integer default 25, p_offset integer default 0, p_region text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  lim integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  off integer := greatest(coalesce(p_offset, 0), 0);
  want text := nullif(upper(trim(coalesce(p_region, ''))), '');
  out jsonb; total integer; done_total integer;
begin
  create temporary table if not exists pq_rows (contact_id uuid, rank_role int, rank_priority int, best_score int, region text) on commit drop;
  truncate pq_rows;
  insert into pq_rows
  select ct.id, agent_role_rank(ct.title, ct.department),
         coalesce(min(case o.priority when 'HOT' then 0 when 'HIGH' then 1 when 'REVIEW' then 2 else 3 end), 4),
         coalesce(max(o.score), 0), co.region
    from contacts ct
    join companies c0 on c0.id = ct.company_id
    join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
    left join opportunities o on o.company_id in (co.id, c0.id) and o.status <> 'dismissed'
   where ct.merged_into_contact_id is null and ct.hidden_reason is null
     and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) > 0
     and (want is null or co.region = want)
     and not exists (select 1 from agent_submissions s where s.kind = 'PROFILE' and s.status = 'PENDING' and s.contact_id = ct.id)
     and not exists (select 1 from agent_profile_checks k where k.contact_id = ct.id and k.outcome = 'NOT_FOUND' and k.checked_at > now() - interval '30 days')
   group by ct.id, ct.title, ct.department, co.region;
  select count(*) into total from pq_rows;
  select count(*) into done_total from contacts ct where ct.merged_into_contact_id is null and ct.hidden_reason is null
     and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) = 0;
  select coalesce(jsonb_agg(row order by rr, rp, bs desc, rg), '[]'::jsonb) into out from (
    select q.rank_role as rr, q.rank_priority as rp, q.best_score as bs, case q.region when 'INTERNATIONAL' then 0 else 1 end as rg,
           jsonb_build_object(
             'contact_id', ct.id, 'name', ct.display_name, 'role_rank', q.rank_role, 'title', ct.title, 'department', ct.department,
             'linkedin', ct.profile_url, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
             'email_status', ct.email_status,
             'needs', agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name),
             'company_id', co.id, 'company', coalesce(co.legal_name, co.normalized_name), 'domain', co.domain,
             'country', co.country, 'region', co.region,
             'leads', (select coalesce(jsonb_agg(jsonb_build_object('opportunity_id', o.id, 'molecule', m.canonical_name, 'priority', o.priority, 'score', o.score)
                                                 order by o.score desc), '[]'::jsonb)
                         from opportunities o join molecules m on m.id = o.molecule_id
                        where o.company_id in (co.id, c0.id) and o.status <> 'dismissed'),
             'found_in', (select coalesce(jsonb_agg(jsonb_build_object('url', src.url, 'type', src.source_type,
                                                    'affiliation', src.extraction_json ->> 'affiliation')), '[]'::jsonb)
                            from (select * from contact_sources cs where cs.contact_id = ct.id order by cs.id limit 3) src),
             'last_checked', (select max(k.checked_at) from agent_profile_checks k where k.contact_id = ct.id)) as row
      from pq_rows q
      join contacts ct on ct.id = q.contact_id
      join companies c0 on c0.id = ct.company_id
      join companies co on co.id = coalesce(c0.merged_into_company_id, c0.id)
     order by q.rank_role, q.rank_priority, q.best_score desc, case q.region when 'INTERNATIONAL' then 0 else 1 end, ct.id
     limit lim offset off) x;
  insert into agent_activity (key_id, action, detail) values (kid, 'profile_queue', jsonb_build_object('count', jsonb_array_length(out), 'offset', off));
  return jsonb_build_object('region', coalesce(want, 'ALL'), 'to_complete', total, 'complete', done_total, 'offset', off, 'limit', lim,
                            'has_more', off + jsonb_array_length(out) < total, 'contacts', out);
end $$;

create or replace function public.agent_jobs(p_limit integer default 25, p_offset integer default 0, p_region text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb; total integer; lim integer := least(greatest(coalesce(p_limit, 25), 1), 100); off integer := greatest(coalesce(p_offset, 0), 0); want text := nullif(upper(trim(coalesce(p_region, ''))), '');
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, c.id as company_id,
           coalesce(c.legal_name, c.normalized_name) as company,
           coalesce(c.domain, (select split_part(ct.primary_email, '@', 2) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                                and ct.merged_into_contact_id is null and ct.hidden_reason is null
                                and agent_company_email_domain(split_part(ct.primary_email, '@', 2), c.normalized_name)
                              group by 1 order by count(*) desc limit 1)) as domain,
           c.domain is null as domain_unconfirmed, c.domain_source, c.country, c.region,
           m.canonical_name as molecule, o.score, o.priority, o.rationale,
           o.likely_need_type as likely_needs, o.decision_maker_role as target_roles, o.last_signal_at,
           (select coalesce(jsonb_agg(jsonb_build_object('contact_id', ct.id, 'name', ct.display_name, 'name_key', ct.normalized_name,
                     'title', ct.title, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
                     'linkedin', ct.profile_url, 'needs', agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name),
                     'pending_update', exists (select 1 from agent_submissions ps where ps.kind = 'PROFILE' and ps.status = 'PENDING' and ps.contact_id = ct.id))), '[]'::jsonb)
              from contacts ct where ct.company_id = c.id
               and ct.merged_into_contact_id is null and ct.hidden_reason is null) as known_contacts,
           (select coalesce(jsonb_agg(s.person_name), '[]'::jsonb) from agent_submissions s
             where s.company_id = c.id and s.kind = 'CONTACT' and s.status = 'PENDING') as already_submitted,
           (select count(*) from contacts ct where ct.company_id = c.id and ct.merged_into_contact_id is null and ct.hidden_reason is null
               and cardinality(agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)) > 0) as profiles_to_complete,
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
