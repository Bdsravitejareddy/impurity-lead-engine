-- Wrong websites found by the old, looser check (re-verified 2026-12-26 with
-- the stricter one): a German pharmacy shop for Ascend Laboratories, a ski
-- resort for Breckenridge, and unrelated German/Indian sites. Cleared so the
-- crawler looks again; sites that block automated checks were left alone.
update public.companies
   set domain = null, domain_source = null, domain_checked_at = null
 where domain_source = 'AUTO_DISCOVERED'
   and domain in ('ascendpharma.de', 'breckenridge.com', 'regeneron.de', 'chemicals.in', 'biomed.de', 'taro.de', 'janssen.de');

-- Verified with the new check: breckenridgepharma.com names Breckenridge and is a pharma site.
update public.companies
   set domain = 'breckenridgepharma.com', domain_source = 'AUTO_DISCOVERED', domain_checked_at = now()
 where id = '4c77b73b-aa9c-5ed4-ad88-9991ce080404' and domain is null;

-- An approved Instinct contact that names the company's website replaces a
-- website the crawler guessed (AUTO_DISCOVERED or LEGACY), not one set by hand.
create or replace function public.agent_domain_on_approval() returns trigger
language plpgsql security definer set search_path = public as $$
declare d text := nullif(lower(regexp_replace(coalesce(new.payload ->> 'company_domain', ''), '^(https?://)?(www\.)?([^/]+).*$', '\3')), '');
begin
  if new.status = 'APPROVED' and old.status is distinct from 'APPROVED' and new.kind = 'CONTACT' and d is not null and d ~ '^[a-z0-9.-]+\.[a-z]{2,}$' then
    update companies set domain = d, domain_source = 'AGENT', domain_checked_at = now()
     where id = coalesce((select merged_into_company_id from companies where id = new.company_id), new.company_id)
       and (domain is null or coalesce(domain_source, 'LEGACY') in ('AUTO_DISCOVERED', 'LEGACY'));
  end if;
  return new;
end $$;
drop trigger if exists agent_domain_on_approval on public.agent_submissions;
create trigger agent_domain_on_approval after update of status on public.agent_submissions
  for each row execute function public.agent_domain_on_approval();

-- Jobs say where each website came from (AUTO_DISCOVERED = crawler guess
-- checked against the homepage; AGENT = approved from Instinct).
create or replace function public.agent_jobs(p_limit integer default 25, p_offset integer default 0, p_region text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare kid uuid := agent_key(); out jsonb; total integer; lim integer := least(greatest(coalesce(p_limit, 25), 1), 100); off integer := greatest(coalesce(p_offset, 0), 0); want text := nullif(upper(trim(coalesce(p_region, ''))), '');
begin
  select coalesce(jsonb_agg(row_to_json(j)::jsonb), '[]'::jsonb) into out from (
    select o.id as opportunity_id, c.id as company_id,
           coalesce(c.legal_name, c.normalized_name) as company,
           coalesce(c.domain, (select split_part(ct.primary_email, '@', 2) from contacts ct where ct.company_id = c.id and ct.primary_email is not null
                                and split_part(ct.primary_email, '@', 2) !~* '(gmail|yahoo|hotmail|outlook)\.' group by 1 order by count(*) desc limit 1)) as domain,
           c.domain is null as domain_unconfirmed, c.domain_source, c.country, c.region,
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
