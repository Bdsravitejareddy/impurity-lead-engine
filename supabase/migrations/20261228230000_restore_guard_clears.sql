-- The first data-quality run cleared five real websites (cipla.com, novonordisk.com,
-- prasco.com, rockwellmed.com, amarin.com) because their homepages render with
-- little text. The guard now only auto-clears parked domains and shops; put these
-- back and dismiss the issues so they are not raised again.
update public.companies c
   set domain = d.current_value, domain_source = 'LEGACY', domain_checked_at = now()
  from public.data_issues d
 where d.company_id = c.id and d.kind = 'COMPANY_DOMAIN' and d.status = 'AUTO_FIXED'
   and d.detail like '%is not a pharma company''s site%' and d.current_value is not null
   and c.domain is null;

update public.data_issues
   set status = 'DISMISSED', resolved_by = 'restored: homepage check too strict', updated_at = now()
 where kind = 'COMPANY_DOMAIN' and status = 'AUTO_FIXED' and detail like '%is not a pharma company''s site%';
