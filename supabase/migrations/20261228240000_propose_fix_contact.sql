-- agent_propose_fix named a variable ctid, which clashes with Postgres's system
-- column on contacts ("column reference ctid is ambiguous"), so every contact
-- issue failed. Same function with the variable renamed.
create or replace function public.agent_propose_fix(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  kid uuid := agent_key();
  d data_issues;
  urls jsonb := coalesce(p -> 'evidence_urls', '[]'::jsonb);
  k text := upper(coalesce(p ->> 'kind', ''));
  proposed text := nullif(trim(coalesce(p ->> 'proposed_value', '')), '');
  cur text;
  cid uuid := nullif(p ->> 'company_id', '')::uuid;
  v_contact uuid := nullif(p ->> 'contact_id', '')::uuid;
  other uuid := nullif(p ->> 'other_company_id', '')::uuid;
begin
  perform agent_check_quota(kid);
  if jsonb_typeof(urls) <> 'array' or jsonb_array_length(urls) = 0
     or exists (select 1 from jsonb_array_elements_text(urls) u where u !~ '^https?://') then
    raise exception 'evidence_urls must be a non-empty list of http(s) links' using errcode = '22023';
  end if;
  if nullif(p ->> 'issue_id', '') is not null then
    select * into d from data_issues where id = (p ->> 'issue_id')::uuid;
    if d.id is null or d.status not in ('OPEN', 'PROPOSED') then raise exception 'issue not found or already resolved' using errcode = '22023'; end if;
    k := d.kind; cid := coalesce(d.company_id, cid); v_contact := coalesce(d.contact_id, v_contact); other := coalesce(other, d.other_company_id);
  end if;
  if k not in ('COMPANY_NAME', 'COMPANY_DOMAIN', 'COMPANY_COUNTRY', 'DUPLICATE_COMPANY', 'CONTACT_WRONG_COMPANY', 'CONTACT_EMAIL', 'OTHER') then
    raise exception 'kind must be COMPANY_NAME, COMPANY_DOMAIN, COMPANY_COUNTRY, DUPLICATE_COMPANY, CONTACT_WRONG_COMPANY, CONTACT_EMAIL or OTHER' using errcode = '22023';
  end if;
  if k like 'COMPANY%' or k = 'DUPLICATE_COMPANY' then
    if cid is null or not exists (select 1 from companies where id = cid) then raise exception 'company_id is required' using errcode = '22023'; end if;
  end if;
  if k like 'CONTACT%' then
    select company_id into cid from contacts where id = v_contact;
    if cid is null then raise exception 'contact_id is required' using errcode = '22023'; end if;
  end if;
  if k = 'DUPLICATE_COMPANY' and (other is null or other = cid or not exists (select 1 from companies where id = other)) then
    raise exception 'other_company_id (the company to merge into) is required' using errcode = '22023';
  end if;
  if k in ('COMPANY_NAME', 'COMPANY_COUNTRY') and proposed is null then raise exception 'proposed_value is required' using errcode = '22023'; end if;
  if k = 'COMPANY_DOMAIN' then
    proposed := lower(regexp_replace(coalesce(proposed, ''), '^(https?://)?(www\.)?([^/]+).*$', '\3'));
    if proposed !~ '^[a-z0-9.-]+\.[a-z]{2,}$' then raise exception 'proposed_value must be a website like example.com' using errcode = '22023'; end if;
  end if;
  select case k when 'COMPANY_NAME' then legal_name when 'COMPANY_DOMAIN' then domain when 'COMPANY_COUNTRY' then country end
    into cur from companies where id = cid;
  if k like 'CONTACT%' then select case k when 'CONTACT_EMAIL' then primary_email else display_name end into cur from contacts where id = v_contact; end if;
  if d.id is not null then
    update data_issues set proposed_value = proposed, detail = coalesce(nullif(p ->> 'detail', ''), detail),
           evidence_urls = (select coalesce(jsonb_agg(distinct u), '[]'::jsonb) from jsonb_array_elements_text(evidence_urls || urls) u),
           other_company_id = other, status = 'PROPOSED', proposed_by = 'instinct', updated_at = now()
     where id = d.id returning * into d;
  else
    insert into data_issues (kind, company_id, contact_id, other_company_id, current_value, proposed_value, detail, evidence_urls,
                             source, proposed_by, status, dedupe_key)
    values (k, cid, v_contact, other, cur, proposed, left(p ->> 'detail', 1000), urls, 'INSTINCT', 'instinct', 'PROPOSED',
            lower(k) || ':' || coalesce(v_contact::text, cid::text) || ':' || coalesce(proposed, other::text, ''))
    on conflict (dedupe_key) where status in ('OPEN', 'PROPOSED', 'DISMISSED') do update
      set evidence_urls = (select coalesce(jsonb_agg(distinct u), '[]'::jsonb) from jsonb_array_elements_text(data_issues.evidence_urls || excluded.evidence_urls) u),
          updated_at = now()
    returning * into d;
  end if;
  insert into agent_activity (key_id, action, detail) values (kid, 'submit_fix', jsonb_build_object('issue_id', d.id, 'kind', d.kind));
  return jsonb_build_object('issue_id', d.id, 'status', d.status);
end $$;
revoke all on function public.agent_propose_fix(jsonb) from public;
grant execute on function public.agent_propose_fix(jsonb) to anon, authenticated;
