# ODDLY — Feature Inventory (audited 2026-11-28)

Row counts are **exact `count(*)`** from production Supabase (queried via
`scripts/audit-prediction-intel.js`; full output:
`data/audit-prediction-intel-output.txt`). "Consumed by model" means the
value reaches the `features` object passed to
`worker/models/meta-ensemble.js predictMatch()` in the live predict cron —
verified by tracing `src/lib/models/ensemble.ts buildFeatures()` (:124-192)
and each `worker/models/market-*.js`.

## A. Features the model actually consumes today

| Feature | Source | DB location | Rows / freshness | Consumed? | Reliability verdict |
|---|---|---|---|---|---|
| Match results history (scores, dates, teams) | `backfill` provider rows | `fixtures` (status=finished) | 27,314 finished, **all ≤ 2026-05-24**; 0 rows Aug–Nov 2026 | YES — Elo (K=32, +65 HA) + last-15 form replayed per run | **POOR for current fixtures** — 6-month gap; 83% of live predictions get elo=1500 / empty form |
| Upcoming fixtures + kickoff | The Odds API | `fixtures` provider=`the-odds-api` | 160 scheduled, 2026-11-27→12-09 | YES | Good within ~2-week odds horizon; no results feed |
| League home advantage / goal expectancy | `league_model_params` | 8 rows, all identical defaults (HA=65, GE=2.6, data_points=0), trained 2026-08-24 | YES (weak) | **Effectively unused** — every league gets the same defaults |
| Model weights + recalibration | offline train/apply scripts | `model_weight_config` `production_v5` | 1 row, trained 2026-11-27, incl. `recalibration` JSONB (theta, BTTS Platt, per-league biases) | YES — core of every probability | Good provenance (walk-forward fitted); but fitted on research set, not live DB |
| Injury impact (team-level, coarse) | one-off `premier-injuries` scrape | `player_injury_data` | **64 rows / 16 teams / 1 fetch** | YES — `homeInjuryImpact` etc. → tiny term in market-1x2.js:105-107 | **UNRELIABLE** — covers <10% of teams, no freshness tracking, single source |
| Rest days / fatigue | derived from `fixtures` last-30d finished | computed in-memory (`ensemble.ts:310-355`) | cache per run | YES (small weight 0.02) | Degraded — last-match lookup window misses current-season gaps |
| League draw/goal base rates | hardcoded (`h2h=0.5`, draw base 0.25, leagueAvgGoals 2.6 default) | n/a | n/a | YES | **NOT data-driven** — h2h literally hardcoded |

## B. Collected but NOT consumed by the prediction model

| Feature | Source | DB location | Rows | Freshness | Consumed by | Reliability verdict |
|---|---|---|---|---|---|---|
| Per-match team xG (for/against, shots, PPDA, possession) | Understat/StatsBomb ingest | `xg_features` | 87,356 | top-5 EU leagues end **2026-05-23**; lower leagues fresh to 2026-11-25 | **NOTHING in prod** — `team-xg.ts` dormant by design; `market-goals.js:81` xG branch unreachable | Data good where present; current-season top-flight xG missing; largest collected-vs-used gap |
| Team xG rolling profiles | derived from xg_features | `team_feature_profiles.avg_xg/avg_xga/xg_last5/home_xg/...` | 443 teams covered | fresh 2026-11-28 | **NOTHING** — only `worker/models/feature-store-loader.js` reads it; that loader is not imported by `src/` | Would be good if wired |
| Team attack/defense/form ratings, shots, fouls, cards, corners, PPDA, npxg | `worker/feature-store-sync.js` (manual) | `team_feature_profiles` (48 cols) | 443 | fresh | **NOTHING in prod path** | Rich but unused |
| Structured injury features per fixture/team | daily sync cron `processInjuryFeatures()` | `team_injury_features` (548), `fixture_injury_features` (274) | fresh daily | predict cron reads them (`getInjuryFeaturesForPrediction`) but **only stores to `injury_features_used` jsonb — never feeds `features`** | Audit/display + data-quality score only | Fresh and reasonably rich — wasted |
| Point-in-time injury snapshots | same | `injury_snapshots` | **0 rows** | — | n/a | Writer exists (`feature-engineering.ts:408-437`) but table empty — likely upsert key mismatch or never triggered |
| Player availability / injury rows | `scripts/collect-injuries*.js`, `/api/v1/injuries/collect` | `player_availability` (64), `player_injury_data` (64) | one-off | feeds team_injury_features computation | Partial (see A) | Sparse |
| Player season stats (minutes, goals, xG, xa…) | `worker/collect-statsbomb.js` | `player_appearances` | 113,623 | **match_date max 2025-07-27 — ~16 months stale** | congestion/squad-depth materializers + match UI only | Stale for current season |
| Player importance scores | `compute-player-importance` scripts | `player_importance` | 3,336 (9183 players in appearances) | 2026-11-27 | squad-depth, match-context UI; injury rows use legacy 1-10 field | OK but unused by model |
| Referee profiles (home bias, cards, goals) | `worker/referee-features.js` | `referee_feature_profiles` | 113 | 2026-11-27 | **NOTHING** — `storeData.refereeProfile` never populated; `market-1x2.js:91-102` referee terms unreachable | Unused; `team_referee_stats`/`team_referee_analysis`/`referee_profiles`/`referee_match_history` all 0 rows |
| Team-vs-referee history | — | `team_referee_stats` | **0** | — | — | Empty |
| League draw calibration champions | learn cron | `league_draw_calibration` | **0** | — | **No consumer** — nothing reads it in predict path | Dead-end output |
| Competition gates | learn cron | `league_model_gates` | **0** (needs settled preds) | — | advisory only → `input_snapshot.league_gate`; never suppresses | Monitoring only |
| Motivation score/class | `scripts/materialize-motivation.ts` | `team_motivation` | 328 | fresh 2026-11-28 | match-context/UI only — **in-flight** | Fresh, unused |
| Fixture congestion (matches/minutes 14d, European midweek) | `scripts/materialize-congestion.ts` + `src/lib/football/congestion.ts` | `fixture_congestion` | 150 | fresh | UI only — **in-flight** | Fresh, unused (note: model's `fatigue` term is a crude rest-day bucket, not this) |
| Squad depth (top-11 vs bench importance) | `materialize-squad-depth.ts` | `team_squad_depth` | 155 | fresh | UI only — **in-flight** | Fresh, unused |
| Manager data | `scripts/ingest-managers.ts` (untracked) | `team_managers` | **0** | — | **in-flight** | Not started |
| Weather per fixture | `scripts/ingest-weather.ts` / `worker/collect-weather.js` | `fixture_weather` | **0** | — | **in-flight**; `src/lib/football/weather.ts` helpers exist | Not started |
| Daily ticket-of-day | `src/lib/tickets/ticket-of-day.ts` | `daily_tickets` | **0** | settle handles; no rows yet | n/a | In-flight |
| Opening odds → implied probabilities | The Odds API sync | `odds_snapshots` | 2,376 (Pinnacle 1,598 / Betway 778); **0 rows older than 7 days** | fresh | `recommendations` value-bets + data-quality; **NOT model probs** — `ensemble.ts` requires `options.fixtureId` which no caller passes | Good leakage-safe code (`market-feature.js`), dead in prod; no historical odds for training the blend |
| Elo ratings (persisted) | — | `elo_ratings` | **0** | — | Elo recomputed in-memory per run; table unused | n/a |
| Confirmed/predicted lineups | `worker/predicted-lineups.js` | (no dedicated table found; `data-quality` lineup_coverage=0) | — | — | data-quality score only | Effectively absent — `lineup_coverage: 0` on latest prediction |
| Head-to-head history | derivable from `fixtures` | n/a | — | — | `features.h2h = 0.5` hardcoded (`ensemble.ts:170`) | **Not implemented** despite being a weighted feature (h2h_weight=0.17375) |
| Market closing odds / odds movement | — | `odds_snapshots` only keeps ~2 wks | — | — | `src/lib/analytics/odds-movement.ts` exists | No long retention → no CLV/closing-line analysis possible |

## C. Evaluation/learning tables — all empty (0 rows)

`settlement_events`, `settlement_feed`, `model_performance`,
`model_performance_history`, `model_predictions`, `prediction_history`,
`match_features`, `historical_matches`, `feature_importance`,
`model_learning_history`, `learning_snapshots`, `validation_results`,
`model_drift_status`, `league_model_gates`, `league_draw_calibration`,
`training_log`, `value_picks`, `live_pick`, `live_stats`,
`team_strengths`, `player_impact`, `player_impact_scores`, `players`,
`accumulators`, `user_bets`, `subscriptions`, admin/audit tables.

These are populated only by settle/learn crons which currently have no
settled predictions to work on (see audit doc §6).

## D. The collected-vs-used gap, quantified

- **~87k xG rows + 443 rich team profiles** → 0 model features.
- **~826 structured injury rows refreshed daily** → stored on prediction
  rows for audit; model sees only the 64-row `player_injury_data` scrape.
- **113 referee profiles** → unreachable code path.
- **328+150+155 in-flight contextual rows** (motivation/congestion/depth)
  → UI only.
- **2,376 odds snapshots/day** → recommendations yes, probabilities no
  (`fixtureId` never passed).
- Conversely the model's *actual* inputs are ~15 hand-rolled aggregates
  over a result history that ends 2026-05-24.
