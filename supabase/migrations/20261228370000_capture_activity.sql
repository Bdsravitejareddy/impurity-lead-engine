-- Clipboard captures may also be a LinkedIn activity page (their comments, reposts and posts).
alter table public.clipboard_captures drop constraint if exists clipboard_captures_part_check;
alter table public.clipboard_captures add constraint clipboard_captures_part_check check (part in ('PROFILE', 'SECTIONS', 'ABOUT', 'ACTIVITY'));
