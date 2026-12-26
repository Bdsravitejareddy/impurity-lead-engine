-- Claude's analysis of each HOT/HIGH lead, written daily by a cloud scheduled
-- task after the crawl (scripts/claude_analysis.py import) and shown on the
-- lead's page. One row per opportunity; each run replaces the previous one.
create table if not exists public.lead_analyses (
  opportunity_id uuid primary key references public.opportunities(id) on delete cascade,
  verdict text not null check (verdict in ('PURSUE','WATCH','NOISE')),
  why_now text not null,
  what_to_offer text,
  who_to_contact text,
  opening_line text,
  risks text,
  confidence numeric check (confidence between 0 and 1),
  evidence_urls text[] not null default '{}',
  model text,
  evidence_count integer,
  analysed_at timestamptz not null default now()
);
create index if not exists lead_analyses_analysed_idx on public.lead_analyses (analysed_at desc);

alter table public.lead_analyses enable row level security;
revoke all on table public.lead_analyses from anon;
grant select on table public.lead_analyses to authenticated;
grant all on table public.lead_analyses to service_role;

drop policy if exists lead_analyses_read on public.lead_analyses;
create policy lead_analyses_read on public.lead_analyses for select to authenticated using (true);
