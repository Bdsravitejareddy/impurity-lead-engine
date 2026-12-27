-- A copied LinkedIn page's Activity feed (posts, comments, "View X's profile",
-- "5d • Edited •") was saved as the person's work. Remove those rows; the
-- clipboard parser now skips the Activity section.
delete from public.contact_works w
 where w.work_type = 'PROFESSIONAL_ACTIVITY'
   and exists (select 1 from public.contact_sources s
                where s.id = any(w.source_ids)
                  and s.source_kind in ('USER_SUPPLIED_PROFESSIONAL_SOURCE', 'MANUAL_SUPPLIED'));
