-- The dashboard read signals by listing every opportunity company and molecule
-- id in the request URL. With 228 companies that URL reached ~18,400
-- characters, past the API gateway's limit, so the request was refused and the
-- dashboard showed "The service took too long to respond". This function
-- returns the same signals (those of a company + molecule pair that has an
-- opportunity, counting merged duplicate companies) without any id list.
-- Security invoker: the caller's read policies on signals still apply.
create or replace function public.dashboard_signals()
returns setof public.signals
language sql stable security invoker set search_path = public as $$
  with recursive chain(id, root, depth) as (
    select id, id, 0 from companies
    union all
    select ch.id, c.merged_into_company_id, ch.depth + 1
      from chain ch join companies c on c.id = ch.root
     where c.merged_into_company_id is not null and ch.depth < 5
  ),
  survivor as (
    select distinct on (id) id, root from chain order by id, depth desc
  ),
  pairs as (
    select distinct sv.root, o.molecule_id
      from opportunities o join survivor sv on sv.id = o.company_id
  )
  select s.*
    from signals s
    join survivor sv on sv.id = s.company_id
    join pairs p on p.root = sv.root and p.molecule_id = s.molecule_id
$$;
revoke all on function public.dashboard_signals() from public, anon;
grant execute on function public.dashboard_signals() to authenticated;
