-- Team venue / location context
--
-- Populated by scripts/ingest-venues.ts from API-Football
-- /teams?league={id}&season={2022..2024} (team.venue.{id,name,city,country})
-- plus /venues?id={id} coordinates when the plan exposes them, falling back
-- to a curated city→lat/lng table / country centroids (see
-- src/lib/football/travel.ts).
--
-- venue_lat/venue_lng are the coordinates actually used downstream (weather
-- lookups, travel distance). venue_city/venue_country keep the raw
-- API-Football venue strings for debugging.

alter table teams add column if not exists venue_name text;
alter table teams add column if not exists venue_city text;
alter table teams add column if not exists venue_country text;
alter table teams add column if not exists venue_lat double precision;
alter table teams add column if not exists venue_lng double precision;

comment on column teams.venue_name is 'API-Football venue.name (stadium) for the team''s home ground.';
comment on column teams.venue_city is 'API-Football venue.city (free-text city name).';
comment on column teams.venue_country is 'API-Football venue.country.';
comment on column teams.venue_lat is 'Resolved latitude: /venues coords, else CITY_COORDS[venue_city], else COUNTRY_CENTROIDS[venue_country].';
comment on column teams.venue_lng is 'Resolved longitude (see venue_lat).';

create index if not exists idx_teams_venue_coords
  on teams (venue_lat, venue_lng)
  where venue_lat is not null;
