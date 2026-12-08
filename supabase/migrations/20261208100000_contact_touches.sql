-- Outreach journey per contact. The shared pipeline records one stage per lead
-- (company + molecule); this records every interaction with a person: how they
-- were reached, what came of it, and what happens next.
create table if not exists public.contact_touches (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  -- The lead the touch was about, as opportunity_pipeline.pipeline_key
  -- (lower(company)|lower(molecule)); null for general relationship touches.
  pipeline_key text,
  channel text not null
    check (channel in ('EMAIL','CALL','LINKEDIN','MEETING','WHATSAPP','OTHER')),
  direction text not null default 'OUTBOUND'
    check (direction in ('OUTBOUND','INBOUND')),
  outcome text not null default 'SENT'
    check (outcome in ('SENT','NO_REPLY','REPLIED','MEETING_BOOKED','NOT_INTERESTED','BOUNCED','WRONG_PERSON','OTHER')),
  notes text,
  next_step text,
  next_step_due date,
  occurred_at timestamptz not null default now(),
  logged_by text default (auth.jwt() ->> 'email'),
  created_at timestamptz not null default now()
);
create index if not exists contact_touches_contact_idx on public.contact_touches (contact_id, occurred_at desc);
create index if not exists contact_touches_pipeline_idx on public.contact_touches (pipeline_key) where pipeline_key is not null;

alter table public.contact_touches enable row level security;
revoke all on table public.contact_touches from anon;
grant select, insert, update, delete on table public.contact_touches to authenticated;
grant all on table public.contact_touches to service_role;

-- Everyone signed in reads the journey; the shared guest account cannot write.
drop policy if exists contact_touches_read on public.contact_touches;
create policy contact_touches_read on public.contact_touches for select to authenticated using (true);
drop policy if exists contact_touches_insert on public.contact_touches;
create policy contact_touches_insert on public.contact_touches for insert to authenticated with check (not public.is_guest());
drop policy if exists contact_touches_update on public.contact_touches;
create policy contact_touches_update on public.contact_touches for update to authenticated using (not public.is_guest()) with check (not public.is_guest());
drop policy if exists contact_touches_delete on public.contact_touches;
create policy contact_touches_delete on public.contact_touches for delete to authenticated using (not public.is_guest());
