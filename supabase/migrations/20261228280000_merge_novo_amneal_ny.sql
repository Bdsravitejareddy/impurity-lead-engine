-- Two companies still showed as separate leads:
--   "NOVO" (Drugs@FDA sponsor for semaglutide NDAs) is Novo Nordisk A/S.
--   Amneal Pharmaceuticals of New York, LLC / "AMNEAL PHARMS NY" are Amneal's NY site.
-- Soft merge (reversible): set merged_into_company_id back to null to undo.
update public.companies
   set merged_into_company_id = '74a920ff-b2ed-5086-95cc-66c57914df8d', merge_reason = 'same company (Drugs@FDA abbreviation)', merged_at = now()
 where id = '7b8be318-e5ca-5c0b-986e-31a3b2d4d1aa' and merged_into_company_id is null
   and exists (select 1 from public.companies where id = '74a920ff-b2ed-5086-95cc-66c57914df8d' and merged_into_company_id is null);
update public.companies
   set merged_into_company_id = 'c150e001-a93c-54a2-a528-af57719bd586', merge_reason = 'Amneal site entity', merged_at = now()
 where id in ('0fc71961-cf78-5b4c-8d11-ba7d5223d7c1', '43468339-295a-54fb-95a6-73f81ff8aa57') and merged_into_company_id is null
   and exists (select 1 from public.companies where id = 'c150e001-a93c-54a2-a528-af57719bd586' and merged_into_company_id is null);
