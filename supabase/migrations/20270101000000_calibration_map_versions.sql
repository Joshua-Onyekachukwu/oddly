-- Calibration map versioning: stores fitted per-market calibration
-- curves produced by /api/v1/cron/refit-calibration from settled
-- production predictions. The runtime (src/lib/models/calibration.ts)
-- prefers the champion row per map_key over the built-in constants.

create table if not exists calibration_map_versions (
  id uuid primary key default gen_random_uuid(),
  map_key text not null,                 -- e.g. '1x2', 'dc|1x', 'dnb|home'
  map_points jsonb not null,             -- [{"p":0.35,"calibrated":0.45}, ...]
  sample_size integer not null default 0,
  -- fit quality on the settled set used for fitting
  log_loss numeric,
  brier numeric,
  -- same metrics for the incumbent map on that set (null = no incumbent)
  baseline_log_loss numeric,
  baseline_brier numeric,
  status text not null default 'candidate'
    check (status in ('candidate', 'champion', 'rejected', 'retired')),
  fit_window jsonb,                      -- {from, to, settledCount}
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists calibration_map_versions_key_status_idx
  on calibration_map_versions (map_key, status, created_at desc);

-- At most one champion per map_key (enforced in application code; this
-- index keeps champion lookups cheap).
create unique index if not exists calibration_map_versions_one_champion
  on calibration_map_versions (map_key)
  where status = 'champion';

alter table calibration_map_versions enable row level security;

-- Service role only: calibration internals are not user-facing data.
create policy "service_role_all" on calibration_map_versions
  for all using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
