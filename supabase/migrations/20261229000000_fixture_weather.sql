-- Fixture weather snapshot (upcoming fixtures)
--
-- Populated by scripts/ingest-weather.ts from Open-Meteo forecast API
-- (free, no key — same source as worker/collect-weather.js) at the home
-- team's venue coordinates for the kickoff hour.
--
-- One row per fixture, refreshed on each ingest run (upsert on fixture_id).
-- Open-Meteo forecast horizon is ~16 days, so only fixtures inside that
-- window get rows; older "upcoming" fixtures simply have no row until they
-- enter the horizon.

create table if not exists fixture_weather (
  fixture_id uuid primary key references fixtures(id) on delete cascade,
  kickoff_temp_c numeric,
  precipitation_mm numeric,
  wind_kmh numeric,
  weather_code integer,
  conditions text,
  goal_weather_index numeric,
  fetched_at timestamptz not null default now()
);

comment on table fixture_weather is
  'Open-Meteo forecast snapshot at kickoff hour for upcoming fixtures. goal_weather_index is a 0-1 goal-friendliness score (1 = neutral, lower suppresses goals).';
comment on column fixture_weather.conditions is
  'WMO weather-code label (clear, slight_rain, thunderstorm, ...).';
comment on column fixture_weather.goal_weather_index is
  'Pure score from src/lib/football/weather.ts goalWeatherIndex(); NOT wired into prediction weights.';

alter table fixture_weather enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'fixture_weather' and policyname = 'Public read fixture weather'
  ) then
    create policy "Public read fixture weather" on fixture_weather
      for select to anon, authenticated using (true);
  end if;
end $$;
