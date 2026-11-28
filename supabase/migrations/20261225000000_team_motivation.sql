-- Team motivation / standings context for match prediction.
--
-- One row per (league, team, season_label) describing the team's position in
-- the latest known standings table plus a motivation classification
-- (title_race | relegation_battle | european_spots | mid_table |
-- nothing_to_play_for), a 0-1 motivation_score and a must_win flag.
--
-- IMPORTANT: written by scripts/materialize-motivation.ts. When the fixtures
-- table has no finished results for the current season yet, standings are
-- carried over from the most recent season with finished fixtures while
-- season_label/progress reflect the current season window. Treat
-- position/points as "latest known table", not a live table.
--
-- Sports data only — public read (same pattern as
-- 20261222000000_public_read_policies.sql), writes service-role only.

create table if not exists team_motivation (
  league_id uuid not null references leagues(id) on delete cascade,
  team_id uuid not null references teams(id) on delete cascade,
  season_label text not null,
  position integer,
  points numeric,
  games_played integer,
  gap_to_leader numeric,
  gap_to_relegation numeric,
  motivation_class text
    check (motivation_class in (
      'title_race', 'relegation_battle', 'european_spots',
      'mid_table', 'nothing_to_play_for'
    )),
  motivation_score numeric,
  computed_at timestamptz not null default now(),
  primary key (league_id, team_id, season_label)
);

comment on table team_motivation is
  'Per-team standings position + motivation class/score for the latest known table. Written by scripts/materialize-motivation.ts.';
comment on column team_motivation.gap_to_relegation is
  'Points relative to the last safe (non-relegated) position; negative = inside/below the zone.';
comment on column team_motivation.season_label is
  'Season window label (YYYY-YY) containing the computation date, e.g. 2026-27.';

create index if not exists idx_team_motivation_team on team_motivation (team_id);
create index if not exists idx_team_motivation_league_season
  on team_motivation (league_id, season_label);

alter table team_motivation enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'team_motivation' and policyname = 'Public read team motivation'
  ) then
    create policy "Public read team motivation" on team_motivation
      for select to anon, authenticated using (true);
  end if;
end $$;
