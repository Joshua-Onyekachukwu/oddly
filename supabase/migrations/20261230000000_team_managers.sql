-- Team manager history (season-level)
--
-- Populated by scripts/ingest-managers.ts from API-Football
-- /coachs?league={id}&season={year} joined to /teams?league&season team ids.
-- One row per (team_id, season). "Season" is the API-Football season label
-- (e.g. 2024 = 2024-25 European season / 2024 calendar season for Brazil/MLS).
--
-- is_current marks the most recent season seen per team.
-- manager_tenure_games is an ESTIMATE: fixtures played since the season
-- window start (approximation of appointment date — API-Football does not
-- expose mid-season appointment dates).

create table if not exists team_managers (
  team_id uuid not null references teams(id) on delete cascade,
  apif_team_id integer,
  manager_name text not null,
  season integer not null,
  is_current boolean not null default false,
  is_new_manager boolean not null default false,
  manager_tenure_games integer,
  first_match_date date,
  computed_at timestamptz not null default now(),
  primary key (team_id, season)
);

comment on table team_managers is
  'Season-level head-coach records from API-Football /coachs. is_new_manager = coach differs from prior season; tenure games are approximated from fixture dates since season start.';

create index if not exists idx_team_managers_current
  on team_managers (team_id) where is_current;

alter table team_managers enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'team_managers' and policyname = 'Public read team managers'
  ) then
    create policy "Public read team managers" on team_managers
      for select to anon, authenticated using (true);
  end if;
end $$;
