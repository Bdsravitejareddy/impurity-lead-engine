-- When the research-paper people search last ran for each opportunity, so the
-- daily run works through every HOT/HIGH lead instead of the same top 10.
alter table if exists public.opportunities
  add column if not exists discovery_checked_at timestamptz;
