-- Squad depth context for match prediction.
--
-- One row per team summarising first-team quality vs bench quality from
-- player_importance scores (ranked by recent starts, tie-broken by
-- importance), plus the summed importance of currently-unavailable
-- players (player_injury_data: injured/suspended full weight,
-- doubtful/likely half weight — see src/lib/football/squad-depth.ts).
--
-- Written by scripts/materialize-squad-depth.ts.
--
-- Sports data only — public read, writes service-role only.

create table if not exists team_squad_depth (
  team_id uuid primary key references teams(id) on delete cascade,
  top11_importance numeric,
  bench_importance numeric,
  depth_ratio numeric,
  injury_exposure numeric,
  squad_size integer,
  computed_at timestamptz not null default now()
);

comment on table team_squad_depth is
  'Per-team first-team vs bench importance sums, depth ratio and injury exposure. Written by scripts/materialize-squad-depth.ts.';
comment on column team_squad_depth.depth_ratio is
  'bench_importance / top11_importance; null when top11_importance is 0.';
comment on column team_squad_depth.injury_exposure is
  'Sum of importance01 of unavailable players weighted by status severity.';

alter table team_squad_depth enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename = 'team_squad_depth' and policyname = 'Public read team squad depth'
  ) then
    create policy "Public read team squad depth" on team_squad_depth
      for select to anon, authenticated using (true);
  end if;
end $$;
