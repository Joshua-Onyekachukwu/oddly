-- API-Football enrichment storage
--
-- api_usage_daily: per-day request counters so enrichment crons can hard-cap
--   spend against the free plan's 100 req/day (resets 00:00 UTC).
-- fixture_enrichments: confirmed lineups (and future per-fixture extras)
--   keyed by API-Football fixture id, linked to fixtures.id when matched.
--
-- Both tables are service-role only (RLS enabled, no anon/authenticated
-- policies) — they are internal ops/model data, not public reads.

create table if not exists api_usage_daily (
  provider text not null,
  day date not null,
  requests integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (provider, day)
);

comment on table api_usage_daily is
  'Daily API request counters per provider. Used by enrichment crons to enforce free-plan quotas (API-Football: 100 req/day, resets 00:00 UTC).';

create table if not exists fixture_enrichments (
  id uuid primary key default gen_random_uuid(),
  fixture_id uuid references fixtures(id) on delete cascade,
  api_fixture_id bigint not null,
  api_league_id integer,
  home_team text,
  away_team text,
  kickoff_time timestamptz,
  lineups jsonb,
  lineup_status text,
  fetched_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table fixture_enrichments is
  'Per-fixture enrichment from API-Football. lineups holds {home,away} StoredLineup JSONB once official XIs publish (~1h before kickoff); lineup_status is available|not_published.';
comment on column fixture_enrichments.fixture_id is
  'Linked fixtures.id when the API fixture could be matched (external_id or league+kickoff); null when unmatched.';
comment on column fixture_enrichments.api_fixture_id is
  'API-Football fixture id — the natural upsert key.';

create unique index if not exists fixture_enrichments_api_fixture_id_key
  on fixture_enrichments (api_fixture_id);
create index if not exists fixture_enrichments_fixture_id_idx
  on fixture_enrichments (fixture_id);
create index if not exists fixture_enrichments_kickoff_idx
  on fixture_enrichments (kickoff_time);

alter table api_usage_daily enable row level security;
alter table fixture_enrichments enable row level security;
