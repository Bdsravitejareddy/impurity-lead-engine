-- Drugs@FDA abbreviates sponsor names ("SUN PHARM INDS", "BRECKENRIDGE PHARM",
-- "ZYDUS HLTHCARE"), which split one company into several rows. The key now
-- also strips those abbreviations and their spelled-out forms; this mirrors
-- impurity_leads.normalize.COMPANY_SUFFIXES (keep the lists equal).
create or replace function public.company_normalization_key(p_name text) returns text
language plpgsql immutable set search_path='' as $$
declare
  value text;
  stripped text;
begin
  value := regexp_replace(lower(coalesce(p_name, '')), '[.''’]', '', 'g');
  value := btrim(regexp_replace(value, '[^[:alnum:]]+', ' ', 'g'));
  loop
    stripped := regexp_replace(value,
      '\s+(incorporated|inc|limited|ltd|llc|llp|lp|plc|corporation|corp|co|ag|gmbh|kg|sa|nv|bv|se|kk|pvt|private|spa|srl|ab|a s|holdings|holding|usa|us|pharmaceuticals|pharmaceutical|pharma|pharms|pharm|inds|industries|labs|laboratories|hlthcare|healthcare|intl|international|therap|therapeutics|sciences|lifesciences|generics|company)$',
      '');
    if stripped = value then
      return value;
    end if;
    value := stripped;
  end loop;
end $$;

-- Soft-merge unmerged rows that now share a key (same survivor rule as
-- 20261104130000_company_normalization.sql). Undo one merge with:
--   update public.companies set merged_into_company_id = null, merge_reason = null, merged_at = null where id = '<duplicate id>';
with keyed as (
  select company.id,
         public.company_normalization_key(company.normalized_name) as key,
         company.domain is not null as has_domain,
         (select count(*) from public.companies child where child.merged_into_company_id = company.id) as merged_children,
         (select count(*) from public.contacts contact where contact.company_id = company.id) as contacts,
         company.first_seen_at
  from public.companies company
  where company.merged_into_company_id is null
),
ranked as (
  select keyed.id,
         first_value(keyed.id) over (
           partition by keyed.key
           order by keyed.has_domain desc, keyed.merged_children desc, keyed.contacts desc, keyed.first_seen_at, keyed.id
         ) as survivor_id
  from keyed
  where keyed.key <> ''
)
update public.companies company
set merged_into_company_id = ranked.survivor_id,
    merge_reason = 'fda_abbreviation_collision',
    merged_at = now()
from ranked
where company.id = ranked.id
  and ranked.id <> ranked.survivor_id
  and company.merged_into_company_id is null;

-- Each surviving company shows the fullest name among itself and the rows merged
-- into it: mixed case beats ALL CAPS, then more words (impurity_leads.normalize.better_company_name).
with names as (
  select coalesce(company.merged_into_company_id, company.id) as survivor_id, company.legal_name,
         row_number() over (
           partition by coalesce(company.merged_into_company_id, company.id)
           order by (company.legal_name <> upper(company.legal_name)) desc,
                    array_length(regexp_split_to_array(btrim(company.legal_name), '\s+'), 1) desc,
                    company.merged_into_company_id is null desc
         ) as rank
  from public.companies company
  where nullif(btrim(company.legal_name), '') is not null
)
update public.companies survivor
set legal_name = names.legal_name
from names
where names.survivor_id = survivor.id and names.rank = 1
  and survivor.merged_into_company_id is null
  and survivor.legal_name is distinct from names.legal_name;

-- Drugs@FDA lists this sponsor only as "LEADING"; FDA recall D-0486-2026 names it in full.
update public.companies set legal_name = 'Leading Pharma, LLC'
where id = '16264489-7de6-541d-a232-4803f9c9b846' and legal_name = 'LEADING';

-- The Instinct job list and contact submissions follow merges to the surviving company,
-- so known contacts and new people land on the company the dashboard shows.
create or replace function public.agent_jobs(p_limit integer default 25) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, c.id as company_id,
           coalesce(c.legal_name, c.normalized_name) as company, c.domain, c.country,
           m.canonical_name as molecule, o.score, o.priority, o.rationale,
           o.likely_need_type as likely_needs, o.decision_maker_role as target_roles, o.last_signal_at,
           (select coalesce(jsonb_agg(jsonb_build_object('name', ct.display_name, 'title', ct.title,
                     'has_email', ct.primary_email is not null, 'linkedin', ct.profile_url)), '[]'::jsonb)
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
     where o.priority in ('HOT','HIGH') and o.status <> 'dismissed'
     order by (select count(*) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                 and ct.merged_into_contact_id is null and ct.hidden_reason is null),
              o.score desc, o.last_signal_at desc nulls last
     limit least(greatest(coalesce(p_limit, 25), 1), 100)) j;
  insert into agent_activity (key_id, action, detail) values (kid, 'jobs', jsonb_build_object('count', jsonb_array_length(out)));
  return out;
end $$;

create or replace function public.agent_submit_contact(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  opp record;
  name text := trim(coalesce(p ->> 'name', ''));
  email text := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  linkedin text := nullif(trim(coalesce(p ->> 'linkedin_url', '')), '');
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  existing uuid;
  sid uuid;
begin
  perform agent_check_quota(kid);
  select o.id, coalesce(c.merged_into_company_id, c.id) as company_id into opp from opportunities o join companies c on c.id = o.company_id where o.id = nullif(p ->> 'opportunity_id', '')::uuid;
  if opp.id is null then raise exception 'opportunity_id must be one returned by agent_jobs' using errcode = '22023'; end if;
  if name !~ '^\S+(\s+\S+){1,4}$' then raise exception 'name must be a person''s full name' using errcode = '22023'; end if;
  if length(coalesce(p ->> 'title', '')) < 2 then raise exception 'title is required' using errcode = '22023'; end if;
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'evidence_urls must be a non-empty list of http(s) links' using errcode = '22023';
  end if;
  if email is not null and email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'email is not valid' using errcode = '22023'; end if;
  if linkedin is not null and linkedin !~* '^https?://([a-z]{2,3}\.)?(www\.)?linkedin\.com/in/' then
    raise exception 'linkedin_url must be a linkedin.com/in/ profile link' using errcode = '22023';
  end if;

  select id into existing from agent_submissions
   where kind = 'CONTACT' and status = 'PENDING' and company_id = opp.company_id
     and agent_person_key(person_name) = agent_person_key(name);
  if existing is not null then
    update agent_submissions
       set payload = payload || p || jsonb_build_object('evidence_urls', (
             select jsonb_agg(distinct u) from (
               select jsonb_array_elements_text(coalesce(payload -> 'evidence_urls', '[]'::jsonb)) u
               union select jsonb_array_elements_text(urls)) all_urls)),
           key_id = kid, created_at = now()
     where id = existing;
    sid := existing;
  else
    insert into agent_submissions (key_id, kind, opportunity_id, company_id, person_name, payload)
    values (kid, 'CONTACT', opp.id, opp.company_id, name, p) returning id into sid;
  end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_contact', jsonb_build_object('submission_id', sid, 'name', name));
  return jsonb_build_object('submission_id', sid, 'status', 'PENDING', 'updated', existing is not null);
end $$;
