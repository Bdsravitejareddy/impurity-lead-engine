-- A company bio pasted for one contact was misread as a LinkedIn page (its
-- "experience" banner looked like LinkedIn's section): the education row is a
-- whole sentence and the "location" is a bio sentence. Remove what that paste
-- saved so the bio can be pasted again and read properly.
do $$
declare src uuid := '25fe85f8-2abe-4e22-bdfb-21c005c467e4';
begin
  if exists (select 1 from public.contact_sources where id = src and source_kind = 'USER_SUPPLIED_PROFESSIONAL_SOURCE') then
    delete from public.contact_claims    where src = any(source_ids);
    delete from public.contact_education where src = any(source_ids);
    delete from public.contact_positions where src = any(source_ids);
    delete from public.contact_works     where src = any(source_ids);
    update public.contact_sources set status = 'REJECTED', processing_status = 'REJECTED', raw_content = null,
           rejection_reason = 'Company bio misread as a LinkedIn page; paste it again.'
     where id = src;
  end if;
end $$;
