-- Clean-up after early clipboard captures:
-- 1. A paste could be saved twice at once, doubling its claims. Keep one of each.
delete from public.contact_claims c
 using public.contact_claims d
 where c.contact_id = d.contact_id and c.claim_text = d.claim_text and c.source_ids = d.source_ids
   and c.ctid > d.ctid
   and exists (select 1 from public.contact_sources s where s.id = any(c.source_ids)
                and s.source_kind in ('USER_SUPPLIED_PROFESSIONAL_SOURCE', 'MANUAL_SUPPLIED'));
-- 2. Superseded pastes keep no copied text (a full-page copy can include LinkedIn's
--    messaging overlay with the team member's own name).
update public.contact_sources
   set raw_content = null
 where source_kind = 'USER_SUPPLIED_PROFESSIONAL_SOURCE' and status = 'REJECTED' and raw_content is not null;
