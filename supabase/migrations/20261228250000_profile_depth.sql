-- Deeper profiles from Instinct: function, jobs to be done, problems, career and
-- education, so Contact 360's JTBD / Problems / Career tabs fill in.
--
-- agent_submit_profile now also takes (all optional, each item with its own evidence
-- in the submission's evidence_urls):
--   "department": "Analytical R&D"
--   "jtbd":      [{"statement", "basis", "discovery_question"?, "provenance": "OBSERVED"|"INFERRED", "confidence"?}]  (max 5)
--   "problems":  [{"problem", "context"?, "observed_date"?}]                                                         (max 5)
--   "career":    [{"company_name", "title", "start_date"?, "end_date"?}]                                              (max 8)
--   "education": [{"institution", "degree"?, "field"?, "end_date"?}]                                                  (max 4)
-- They are written to contact_jtbd / contact_problems / contact_positions /
-- contact_education when the team approves the submission.

-- What a contact still lacks, for the profile queue.
create or replace function public.agent_contact_needs(p_contact uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select agent_profile_needs(ct.title, ct.profile_url, ct.primary_email, ct.display_name)
         || array_remove(array[
              case when coalesce(trim(ct.department), '') = '' then 'function' end,
              case when not exists (select 1 from contact_jtbd j where j.contact_id = ct.id) then 'jtbd' end,
              case when not exists (select 1 from contact_positions cp where cp.contact_id = ct.id) then 'career' end
            ], null)
    from contacts ct where ct.id = p_contact
$$;
revoke all on function public.agent_contact_needs(uuid) from public, anon, authenticated;

create or replace function public.agent_clean_list(p jsonb, p_max integer, p_required text) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(e), '[]'::jsonb) from (
    select e from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) e
     where jsonb_typeof(e) = 'object' and coalesce(trim(e ->> p_required), '') <> ''
     limit p_max) x
$$;

create or replace function public.agent_submit_profile(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  ct contacts;
  email text := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  linkedin text := nullif(trim(coalesce(p ->> 'linkedin_url', '')), '');
  full_name text := nullif(trim(coalesce(p ->> 'full_name', '')), '');
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  pending uuid;
  sid uuid;
  current jsonb;
  depth integer;
begin
  perform agent_check_quota(kid);
  select * into ct from contacts where id = nullif(p ->> 'contact_id', '')::uuid;
  if ct.id is null then raise exception 'contact_id must be a contact from agent_profile_queue or agent_jobs' using errcode = '22023'; end if;
  if ct.merged_into_contact_id is not null then select * into ct from contacts where id = ct.merged_into_contact_id; end if;
  if ct.hidden_reason is not null then raise exception 'that contact was removed (%); do not update it', ct.hidden_reason using errcode = '22023'; end if;
  p := p || jsonb_build_object(
    'jtbd', agent_clean_list(p -> 'jtbd', 5, 'statement'),
    'problems', agent_clean_list(p -> 'problems', 5, 'problem'),
    'career', agent_clean_list(p -> 'career', 8, 'title'),
    'education', agent_clean_list(p -> 'education', 4, 'institution'));
  depth := jsonb_array_length(p -> 'jtbd') + jsonb_array_length(p -> 'problems') + jsonb_array_length(p -> 'career') + jsonb_array_length(p -> 'education');
  if coalesce(nullif(p ->> 'title', ''), linkedin, email, full_name, nullif(p ->> 'department', '')) is null and depth = 0 then
    raise exception 'give at least one of title, department, linkedin_url, email, full_name, jtbd, problems, career, education' using errcode = '22023';
  end if;
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'evidence_urls must be a non-empty list of http(s) links' using errcode = '22023';
  end if;
  if email is not null and email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'email is not valid' using errcode = '22023'; end if;
  if linkedin is not null and linkedin !~* '^https?://([a-z]{2,3}\.)?(www\.)?linkedin\.com/in/' then
    raise exception 'linkedin_url must be a linkedin.com/in/ profile link' using errcode = '22023';
  end if;
  if full_name is not null and split_part(agent_person_key(full_name), ' ', -1) <> split_part(agent_person_key(ct.display_name), ' ', -1) then
    raise exception 'full_name must keep the surname of %', ct.display_name using errcode = '22023';
  end if;
  current := jsonb_build_object('name', ct.display_name, 'title', ct.title, 'department', ct.department,
                                'linkedin_url', ct.profile_url, 'email', ct.primary_email);
  select id into pending from agent_submissions where kind = 'PROFILE' and status = 'PENDING' and contact_id = ct.id limit 1;
  if pending is not null then
    update agent_submissions
       set payload = payload || (p - 'evidence_urls') || jsonb_build_object('current', current,
             'evidence_urls', (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
                                 from jsonb_array_elements_text(coalesce(payload -> 'evidence_urls', '[]'::jsonb) || urls) u)),
           key_id = kid, created_at = now()
     where id = pending returning id into sid;
  else
    insert into agent_submissions (key_id, kind, company_id, contact_id, person_name, payload)
    values (kid, 'PROFILE', ct.company_id, ct.id, coalesce(full_name, ct.display_name), p || jsonb_build_object('current', current))
    returning id into sid;
  end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_profile', jsonb_build_object('submission_id', sid, 'contact_id', ct.id));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING', 'current', current);
end $$;
revoke all on function public.agent_submit_profile(jsonb) from public;
grant execute on function public.agent_submit_profile(jsonb) to anon, authenticated;

-- On approval, write the depth fields to the Contact 360 tables, citing the
-- submission's evidence links. Runs after review_agent_submission marks it APPROVED.
create or replace function public.agent_profile_depth_on_approve() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p jsonb := new.payload;
  src uuid[];
  e jsonb;
  d date;
begin
  if new.kind <> 'PROFILE' or new.status <> 'APPROVED' or old.status = 'APPROVED' or new.contact_id is null or p ? 'flag' then return new; end if;
  select coalesce(array_agg(cs.id), '{}') into src from contact_sources cs
   where cs.contact_id = new.contact_id and cs.url in (select jsonb_array_elements_text(coalesce(p -> 'evidence_urls', '[]'::jsonb)));
  for e in select jsonb_array_elements(coalesce(p -> 'jtbd', '[]'::jsonb)) loop
    insert into contact_jtbd (contact_id, statement, basis, discovery_question, provenance, confidence, source_ids)
    values (new.contact_id, left(e ->> 'statement', 400), left(e ->> 'basis', 600), left(e ->> 'discovery_question', 300),
            case upper(coalesce(e ->> 'provenance', '')) when 'OBSERVED' then 'OBSERVED' else 'INFERRED' end,
            least(greatest(coalesce((e ->> 'confidence')::numeric, 0.6), 0), 1), src);
  end loop;
  for e in select jsonb_array_elements(coalesce(p -> 'problems', '[]'::jsonb)) loop
    begin d := nullif(e ->> 'observed_date', '')::date; exception when others then d := null; end;
    insert into contact_problems (contact_id, problem, context, attribution, observed_date, confidence, source_ids)
    values (new.contact_id, left(e ->> 'problem', 400), left(e ->> 'context', 600), 'DIRECT', d, 0.6, src);
  end loop;
  for e in select jsonb_array_elements(coalesce(p -> 'career', '[]'::jsonb)) loop
    if not exists (select 1 from contact_positions cp where cp.contact_id = new.contact_id and lower(cp.title) = lower(e ->> 'title')
                     and lower(coalesce(cp.company_name, '')) = lower(coalesce(e ->> 'company_name', ''))) then
      insert into contact_positions (contact_id, company_name, title, start_date, end_date, date_precision, attribution, confidence, source_ids)
      values (new.contact_id, left(e ->> 'company_name', 200), left(e ->> 'title', 200),
              case when coalesce(e ->> 'start_date', '') ~ '^\d{4}' then to_date(left(e ->> 'start_date', 4) || '-01-01', 'YYYY-MM-DD') end,
              case when coalesce(e ->> 'end_date', '') ~ '^\d{4}' then to_date(left(e ->> 'end_date', 4) || '-01-01', 'YYYY-MM-DD') end,
              'YEAR', 'PERSON_DIRECT', 0.7, src);
    end if;
  end loop;
  for e in select jsonb_array_elements(coalesce(p -> 'education', '[]'::jsonb)) loop
    insert into contact_education (contact_id, institution, degree, field, end_date, confidence, source_ids)
    values (new.contact_id, left(e ->> 'institution', 200), left(e ->> 'degree', 120), left(e ->> 'field', 200),
            case when coalesce(e ->> 'end_date', '') ~ '^\d{4}' then to_date(left(e ->> 'end_date', 4) || '-01-01', 'YYYY-MM-DD') end,
            0.7, src);
  end loop;
  return new;
end $$;
drop trigger if exists agent_profile_depth_on_approve on public.agent_submissions;
create trigger agent_profile_depth_on_approve after update of status on public.agent_submissions
  for each row execute function public.agent_profile_depth_on_approve();

-- The profile queue now also lists people missing a function, JTBD or career
-- (same order: analytical / QC / regulatory first, then best leads).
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
     and cardinality(agent_contact_needs(ct.id)) > 0
     and (want is null or co.region = want)
     and not exists (select 1 from agent_submissions s where s.kind = 'PROFILE' and s.status = 'PENDING' and s.contact_id = ct.id)
     and not exists (select 1 from agent_profile_checks k where k.contact_id = ct.id and k.outcome = 'NOT_FOUND' and k.checked_at > now() - interval '30 days')
   group by ct.id, ct.title, ct.department, co.region;
  select count(*) into total from pq_rows;
  select count(*) into done_total from contacts ct where ct.merged_into_contact_id is null and ct.hidden_reason is null
     and cardinality(agent_contact_needs(ct.id)) = 0;
  select coalesce(jsonb_agg(row order by rr, rp, bs desc, rg), '[]'::jsonb) into out from (
    select q.rank_role as rr, q.rank_priority as rp, q.best_score as bs, case q.region when 'INTERNATIONAL' then 0 else 1 end as rg,
           jsonb_build_object(
             'contact_id', ct.id, 'name', ct.display_name, 'role_rank', q.rank_role, 'title', ct.title, 'department', ct.department,
             'linkedin', ct.profile_url, 'has_email', ct.primary_email is not null, 'email_domain', split_part(ct.primary_email, '@', 2),
             'email_status', ct.email_status,
             'needs', agent_contact_needs(ct.id),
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
