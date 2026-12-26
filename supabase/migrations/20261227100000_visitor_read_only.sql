-- Open dashboard: visitors who arrive without signing in get a Supabase
-- anonymous session (role "authenticated", JWT claim is_anonymous = true).
-- Treat them exactly like the shared guest account: they can read what
-- signed-in users read, and every restrictive guest_no_* policy blocks their
-- writes. Keep the guest email in sync with GUEST_EMAIL in web/src/lib/guest.ts.
create or replace function public.is_guest()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(lower(auth.jwt() ->> 'email'), '') = 'guest@svak-intelligence.pages.dev'
      or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
$$;

grant execute on function public.is_guest() to authenticated;
