-- Fixture congestion / rotation-risk context for match prediction.
--
-- One row per fixture describing each side's match load in the 14 days
-- before/after kickoff, days since the previous match, whether a European
-- competition (UCL/UEL/UECL) fixture fell within 4 days before a domestic
-- fixture, and squad minutes played in the prior 14 days.
--
-- Written by scripts/materialize-congestion.ts for upcoming fixtures.
-- NOTE: player_appearances.minutes_played coverage currently lags real
-- match dates, so *_minutes_14d may be 0 until appearances are refreshed —
-- matches_14d/turnaround remain reliable.
--
-- Sports data only — public read, writes service-role only.

create table if not exists fixture_congestion (
  fixture_id uuid primary key references fixtures(id) on delete cascade,
  home_matches_14d integer,
  away_matches_14d integer,
  home_turnaround_days integer,
  away_turnaround_days integer,
  home_midweek_european boolean,
  away_midweek_european boolean,
  home_minutes_14d integer,
  away_minutes_14d integer,
  computed_at timestamptz not null default now()
);

comment on table fixture_congestion is
  'Per-fixture congestion/rotation signals (14-day match load, turnaround, midweek European, squad minutes). Written by scripts/materialize-congestion.ts.';
comment on column fixture_congestion.home_midweek_european is
  'True when the home team played a UCL/UEL/UECL fixture within 4 days before this (domestic) fixture.';

create index if not exists idx_fixture_congestion_fixture on fixture_congestion (fixture_id);

alter table fixture_congestion enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'fixture_congestion' and policyname = 'Public read fixture congestion'
  ) then
    create policy "Public read fixture congestion" on fixture_congestion
      for select to anon, authenticated using (true);
  end if;
end $$;
