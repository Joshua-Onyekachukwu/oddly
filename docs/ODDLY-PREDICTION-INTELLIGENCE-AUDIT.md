# ODDLY — Prediction Intelligence Audit

**Date:** 2026-11-28 · **Scope:** end-to-end trace of the prediction pipeline
(collection → features → models → probabilities → storage → settlement →
evaluation → feedback). Analysis only; no `src/` changes.

**Method:** code trace of `src/lib/sync/*`, `src/app/api/v1/cron/*`,
`src/lib/models/*`, `worker/models/*`, `worker/*.js`, plus live Supabase
queries (row counts, freshness, column populations) via `scripts/dbq.js`
and the new `scripts/audit-prediction-intel.js` (output archived at
`data/audit-prediction-intel-output.txt`).

---

## 0. Executive summary — the three structural findings

1. **The loop is open at the worst point: there is no results feed.**
   All 160 upcoming fixtures are `provider='the-odds-api'`
   (`fixtures.provider` counts: 27,314 `backfill` + 160 `the-odds-api`,
   **zero `api-football` rows**). The Odds API sync only ingests odds —
   it never writes scores (`src/lib/sync/odds.ts` has no scores endpoint).
   The API-Football sync (`src/lib/sync/fixtures.ts:254`) upserts by
   `(provider, external_id)` and its free plan only covers 2022–2024
   seasons (acknowledged in `src/app/api/v1/cron/sync/route.ts:48-59`),
   so it produces **zero current-season rows** and could never update the
   odds-api fixtures anyway (different provider key → it would create
   duplicates, not update). Consequence: `status='finished'` fixtures all
   end at **2026-05-24**; every one of the **1,846 predictions is
   `result='pending'`**; `settlement_events`, `settlement_feed`,
   `model_performance`, `learning_snapshots`, `league_model_gates`,
   `league_draw_calibration`, `validation_results`, `model_drift_status`
   are all **0 rows**. The learn/settle/validate crons run daily and
   succeed — against an empty set.

2. **A large collected-vs-used gap.** The single biggest xG store
   (`xg_features`, 87,356 rows), the entire injury feature pipeline
   (`team_injury_features` 548, `fixture_injury_features` 274,
   `team_injury_features` computed daily by the sync cron), referee
   profiles (113), and the brand-new motivation/congestion/squad-depth
   tables are **collected but never reach the model's feature vector**.
   The production feature vector (`buildFeatures` in
   `src/lib/models/ensemble.ts:124-192`) contains only: Elo diff, last-15
   match form aggregates, rest days, league home-advantage/goal-expectancy
   from `league_model_params`, a tiny injury term from the sparse
   `player_injury_data` table, and — dead code — opening-odds market
   features that are never activated because no caller passes
   `options.fixtureId`.

3. **Even the features that ARE used are stale or degenerate for most
   fixtures.** Elo/form are rebuilt per run from the last 2,000 finished
   fixtures — all of which end 2026-05-24 (the Jun–Oct 2026 season is
   absent; `fixtures` has **0 rows between 2026-08-01 and 2026-11-26**).
   **1,534 of 1,846 predictions (83%) have `home_elo=1500`** — i.e. the
   team was not found in the Elo map at all (name mismatch between
   backfill canonical names and Odds-API team names, or genuinely new
   teams). For those fixtures the model emits near-prior probabilities.

---

## 1. Data collection — what feeds the DB and on what schedule

### 1.1 Cron-driven (live, vercel.json)

`vercel.json` schedules (all UTC): sync `0 2 * * *`, predict `30 2 * * *`,
settle `0 3 * * *`, archive `30 3 * * *`, cleanup `0 4 * * *`,
learn `0 3 * * 0`, validate `0 5 * * *`. (`cron/pipeline` and
`cron/daily` routes exist but are **not** scheduled.) `cron_runs` shows
all jobs executing SUCCESS on 2026-11-27/28.

| Cron | Route | What it does | Evidence |
|---|---|---|---|
| sync | `src/app/api/v1/cron/sync/route.ts` | ① `syncAllOdds()` — The Odds API, 10 soccer leagues, bulk `h2h,totals` + per-event `btts,double_chance,draw_no_bet`, regions uk+eu, bookmakers Pinnacle+Betway → `fixtures` (provider `the-odds-api`) + `odds_snapshots`. ② `syncTodayFixtures()` — API-Football today-only (currently yields nothing). ③ `processInjuryFeatures()` → `team_injury_features`, `fixture_injury_features`, `injury_snapshots` for next-7-day scheduled fixtures. | `src/lib/sync/odds.ts:18-31,653-683`; `src/lib/injury/feature-engineering.ts:450-523` |
| predict | `src/app/api/v1/cron/predict/route.ts` | Fixtures scheduled in next 48h → `predictMatchEnsemble()` → insert ~24 market rows per fixture into `predictions`; derives `recommendations` (value bets). | route.ts:43-319 |
| settle | `src/app/api/v1/cron/settle/route.ts` | Finished fixtures in last 7 days → `checkPredictionOutcome` tri-state → update `predictions.result`, write `settlement_events`, upsert `settlement_feed`, update `model_performance`, settle `daily_tickets`. | route.ts:156-514 |
| archive | `src/app/api/v1/cron/archive/route.ts` | Backstop upsert of settled predictions into `settlement_feed`. | route.ts:25-77 |
| cleanup | `src/app/api/v1/cron/cleanup/route.ts` | Housekeeping (locks, old rows). | — |
| learn | `src/app/api/v1/cron/learn/route.ts` | Weekly: accuracy/Brier/calibration over settled predictions, per-league draw calibration → `league_draw_calibration`, competition gates → `league_model_gates`, drift → `model_drift_status`, refreshes MVs. **Monitoring only — never updates model weights.** | route.ts:70-395 |
| validate | `src/app/api/v1/cron/validate/route.ts` | Daily walk-forward validation metrics → `validation_results`. Currently writes nothing (0 rows). | route.ts:106-200 |

### 1.2 Manual / offline collectors (npm scripts — NOT scheduled)

| Collector | Output table(s) | Rows | Freshness |
|---|---|---|---|
| `worker/collect-statsbomb.js` | `player_appearances` (113,623), `xg_features` (partial) | match_date max **2025-07-27** — ~16 months stale vs current season | created_at recent (re-ingest of old data) |
| `scripts/ingest-xg.cjs` | `xg_features` (87,356) + `team_feature_profiles` xG columns | La Liga/Serie A/PL/L1/Bundesliga end **2026-05-23** (last season); MLS/Championship/Brasileirão/Süper Lig/etc. fresh to **2026-11-25** | mixed |
| `worker/feature-store-sync.js` (`npm run feature:sync`) | `team_feature_profiles` (443, all teams covered, fresh 2026-11-28), `referee_feature_profiles` (113) | fresh | manual |
| `worker/referee-features.js`, `scripts/analyze-referees.js` | `referee_feature_profiles`, `team_referee_stats` | 113 / **0** | stale/manual |
| `scripts/materialize-motivation.ts`, `materialize-congestion.ts`, `materialize-squad-depth.ts` | `team_motivation` (328), `fixture_congestion` (150), `team_squad_depth` (155) | all fresh 2026-11-28 (in-flight feature work) | manual |
| `scripts/ingest-managers.ts` (untracked, new) | `team_managers` | **0 rows** | in-flight |
| `scripts/ingest-venues.ts`, `scripts/ingest-weather.ts`, `worker/collect-weather.js` | `fixture_weather` | **0 rows** | in-flight/unused |
| `scripts/compute-player-importance.js`, `scripts/compute-features.js`, `worker/calculate-player-impact.js` | `player_importance` (3,336), `player_impact*` (0), `match_features` (0), `historical_matches` (0) | importance fresh-ish (2026-11-27) | manual |
| `scripts/collect-injuries*.js`, `/api/v1/injuries/collect` | `player_injury_data` (64 rows, 16 teams, single source `premier-injuries`, single fetch 2026-11-27), `player_availability` (64), `injury_snapshots` (**0** — feature-engineering upserts are keyed but table empty; verify writer path) | sparse | partial |
| `scripts/backfill-*.js`, `store-historical.js` | `fixtures` provider=`backfill` (27,314 finished, through **2026-05-24**) | historical only | one-off |
| Odds history | `odds_snapshots` (2,376; Pinnacle 1,598 / Betway 778) | **only upcoming fixtures; 0 rows older than 7 days** — no closing-odds archive | daily sync |

**Sources summary:** The Odds API (odds + fixture skeletons) and
API-Football (fixtures/scores — currently dead for current season) are the
only *scheduled* feeds. Everything richer (xG, player events, injuries,
referees, motivation, congestion, weather, managers) is batch/manual.

---

## 2. Feature engineering — where features live

Feature-bearing tables and their consumers (verified by grep of
`src/lib/models/ensemble.ts`, `worker/models/*.js`, cron routes):

| Table | Rows | Freshness | Consumed by production model? |
|---|---|---|---|
| `fixtures` + `teams` + `leagues` | 27,634 / 443 / 21 | hist→2026-05-24, upcoming→2026-12-09 | **YES** — Elo/form replay, kickoff, league_id |
| `league_model_params` | 8 | stale (trained 2026-08-24; all rows identical defaults: `home_advantage=65`, `goal_expectancy=2.6`, `data_points=0`) | **YES** (weakly — league HA + avg goals) |
| `model_weight_config` (`production_v5`) | 1 | trained 2026-11-27 | **YES** — core logistic weights + `recalibration` JSONB (theta, BTTS Platt, per-league biases) |
| `player_injury_data` | 64 (16 teams, 1 source) | one-off fetch | **YES** — `ensemble.ts:428-458` computes `homeInjuryImpact` etc.; consumed only by `market-1x2.js:105-107` |
| `odds_snapshots` | 2,376 | fresh (today) | **PARTIAL** — used by `recommendations/ensemble.ts` (value bets) and `data-quality.ts`; **NOT** by model probabilities (see §4.4) |
| `xg_features` | 87,356 | top-5 leagues stale (end May 2026); lower leagues fresh | **NO** — `buildFeatures` never emits `homeXG`/`awayXG`; `market-goals.js:81` xG branch unreachable; `src/lib/xg/team-xg.ts` is explicitly dormant (its own header says "follow-up will call") |
| `team_feature_profiles` | 443 (100% team coverage) | fresh | **NO** — only `worker/models/feature-store-loader.js` reads it, and that loader is **not imported anywhere in `src/`** |
| `fixture_injury_features` / `team_injury_features` | 274 / 548 | fresh (daily via sync cron) | **NO** — predict cron calls `getInjuryFeaturesForPrediction()` (`predict/route.ts:215`) but only writes it to `injury_features_used` jsonb for audit; the values never enter `features` |
| `injury_snapshots` | **0** | — | n/a (writer exists in feature-engineering.ts:408-437 but table empty) |
| `player_availability` | 64 | — | feeds injury feature computation + data-quality score only |
| `player_appearances` | 113,623 | match_date max **2025-07-27** | **NO** (model) — used by `congestion.ts`/`squad-depth.ts` materializers and match-context UI |
| `player_importance` | 3,336 | 2026-11-27 | **NO** (model) — used by squad-depth/match-context; injury rows carry a legacy 1-10 `player_importance` that IS used |
| `referee_feature_profiles` | 113 | 2026-11-27 | **NO** — `storeData.refereeProfile` is destructured in `meta-ensemble.js:154` but `ensemble.ts` never populates it; `features.refereeHomeBias` etc. never set (`market-1x2.js:91-102` dead) |
| `team_referee_stats`, `team_referee_analysis`, `referee_profiles`, `referee_match_history` | 0 | — | dormant |
| `team_motivation` | 328 | fresh | **NO** — in-flight; consumed only by match-context/UI |
| `fixture_congestion` | 150 | fresh | **NO** — in-flight; UI only |
| `team_squad_depth` | 155 | fresh | **NO** — in-flight; UI only |
| `team_managers` | **0** | — | in-flight (`scripts/ingest-managers.ts` untracked) |
| `fixture_weather` | **0** | — | in-flight (`scripts/ingest-weather.ts` never run) |
| `daily_tickets` | **0** | — | ticket-of-day feature; settle handles it but none exist yet |
| `elo_ratings` | **0** | — | Elo is computed in-memory per cron run, never persisted |
| `match_features`, `historical_matches`, `model_predictions`, `prediction_history`, `feature_importance`, `model_learning_history`, `learning_snapshots`, `model_performance*`, `validation_results`, `league_model_gates`, `league_draw_calibration`, `model_drift_status` | all **0** | — | dormant eval/learning infra (see §7) |

**In-flight tables** (added concurrently, per task brief): `team_motivation`,
`fixture_congestion`, `team_squad_depth`, `team_managers`,
`fixture_weather`, `daily_tickets` — all exist in DB; only the first three
have rows, and none feed the model.

---

## 3. Models — what actually generates predictions

### 3.1 Production path (live)

`predictMatchEnsemble()` (`src/lib/models/ensemble.ts:238`) →
`worker/models/meta-ensemble.js` `predictMatch()` (`meta-ensemble.js:153`).
Version string written to every row: `v2.0-meta-ensemble` (all 1,846
predictions). Sub-models, all invoked inside `predictMatch`:

| Sub-model | File | Role |
|---|---|---|
| 1X2 | `worker/models/market-1x2.js` | Logistic regression, ~14 weighted features → home/draw/away logits (home prob via sigmoid; draw = crude Elo-based base `0.25 ± eloDiff term`, market-1x2.js:121-128) |
| Draw | `worker/models/market-draw.js` | Dedicated draw logistic w/ 15 signals → `adjustProbs` redistributes home/away (meta-ensemble.js:162-169) |
| Goals/OU | `worker/models/market-goals.js` | Poisson score grid; lambdas from log-ratio-amplified GF/GA vs league avg (×1.5 amp, clamp 0.5-4.5); optional xG branch unreachable |
| BTTS | `worker/models/market-btts.js` | P(both score) from the goals grid + small xG/expGoals adjustments |
| DC | `worker/models/market-dc.js` | Pure sums of refined 1X2 probs |
| DNB/HomeGoals/AwayGoals | derived in `meta-ensemble.js:250-281` | DNB = home/(home+away); team totals from grid margins |
| Cross-model | `worker/models/cross-model-signals.js` | Two-pass signal refinement |
| Market-odds blend | `worker/models/market-feature.js` | Devigged opening odds → blend into 1X2 (see §4.4 — **dead in prod**) |
| Dixon-Coles | `worker/models/market-dixon-coles.js` | **DORMANT** — referenced only by `scripts/eval-dixon-coles.js`, `backtest-models.js`, `simulate-v2.js`, `run-simulation.js`. Not imported by meta-ensemble or ensemble.ts |

### 3.2 Dormant / manual engines

- **NVIDIA LLM engine** (`src/lib/nvidia/prediction-engine.ts`, 10 API keys in env): only reachable via `POST /api/v1/predictions/generate` (manual). Not in any cron. `recommendations/ensemble.ts` comments confirm the ensemble path "replaced" it for value bets.
- **`worker/ensemble-model.js`** (1,116 lines), `worker/daily-loop.js`, `worker/betting-pipeline.js`, `worker/betting-agent.js`, `worker/market-models.js`, `worker/ah-features.js`, `worker/scrape-ah-odds.js`, `worker/clv-tracker.js`, `worker/rollover-backtest.js`, `worker/pre-match-update.js`, `worker/predicted-lineups.js`, `worker/weekly-retrain.js`, `worker/research-dataset.js` — standalone node scripts run via npm scripts; none are wired into Vercel crons. `weekly-retrain.js` is the intended weight retrain but is manual-only.
- **Python trainers** (`scripts/train-*.py`, `optuna-1x2.py`, `calibrate-isotonic.py`) — offline XGBoost experiments; outputs do not flow into `model_weight_config` (that table was written by `scripts/apply-1x2-recal.js` + a one-off train).

### 3.3 Callers of the production ensemble

- `cron/predict` route.ts:207 — `predictMatchEnsemble(home, away, league_id, eloMap, formMap, kickoff_time)` — **no `options.fixtureId`**.
- `cron/pipeline` route.ts:235 — same signature, also no fixtureId (and pipeline cron isn't scheduled anyway).
- `cron/settle` route.ts:248 — re-runs the ensemble at settlement time **without kickoff_time** (so rest-days default to 4 and no odds features) purely to build `smart_selection` diagnostics and failure analysis. Ensemble output here is *not* what was stored — settlement scores the stored `market`/`selection` strings via `checkPredictionOutcome`, which is correct, but the re-prediction is only for diagnostics.

---

## 4. Probability calculation — how each market is produced

### 4.1 Feature vector actually built (`ensemble.ts:124-192`)

`buildFeatures()` emits: `eloDiff` (Elo + league HA 65), `homePPG/awayPPG`,
`homeGF/homeGA/awayGF/awayGA` (home/away splits, last-8), `cleanSheet`,
`homeWinRate/awayWinRate`, `streak` diff, `fatigue` (rest-day buckets),
`h2h=0.5` **hardcoded**, goals-model extras (`leagueAvgGoals`), BTTS extras
(`scoresRate/concedesRate`), injury extras (`homeInjuryImpact`,
`awayInjuryImpact`, `*InjuriesRuledOut` — from `player_injury_data` only),
`restDaysHome/Away`, `leagueHomeAdvantage`. Optionally `marketImplied*`
(never in prod — see 4.4). **Nothing else.** No xG, no referee, no
motivation, no congestion, no squad depth, no weather, no true H2H, no
odds, no lineup.

Elo is rebuilt per run: replay last 2,000 finished fixtures chronologically,
K=32, +65 home edge (`predict/route.ts:84-123`). Form = last 15 matches via
`getTeamStats` (`ensemble.ts:82-120`).

### 4.2 Market math

- **1X2** (`market-1x2.js:71-163`): `z = intercept + Σ wᵢfᵢ` over 14 features
  (weights from `model_weight_config.production_v5`, e.g.
  `elo_diff_weight=0.00367`, `clean_sheet_weight=0.48125`); `home=sigmoid(z)`;
  draw = `clamp(0.25 + eloBalance term)` — a **hand-set base, not learned**;
  away = residual; normalized. Then draw model overrides draw and
  `adjustProbs` redistributes (market-draw.js:239-284) with asymmetric
  "trust the draw model" rules.
- **BTTS** (`market-btts.js`): from Poisson grid — `1 − P(home 0) − P(away 0)
  + P(0-0)`; ±5% expectedGoals tweak; xG tweak dead.
- **OU** (`market-goals.js`): lambdas = `leagueAvgPerTeam × exp((attack +
  oppWeakDefense) × 1.5)`, clamped; OU probabilities = tail sums of the
  total-goals distribution at lines 0.5/1.5/2.5/3.5/4.5.
- **DC**: `dc1X=home+draw`, `dcX2=draw+away`, `dc12=home+away` on refined
  probs — inherits all 1X2 error.
- **DNB**: `home/(home+away)`; **HomeGoals/AwayGoals**: grid margins.
- **Cross-model refine** (`cross-model-signals.js:101-153`): multiplicative
  nudges (±3-6%) between goals/1X2/BTTS/DC. **Bug:** `computeSignals` looks
  for `modelOutputs.draw` (line 90) but `initialOutputs` in meta-ensemble
  has keys `oneXtwo/goals/btts/dc` — the draw result is never included, so
  `signals.fromDraw` is always undefined and the three draw-driven
  refinements (lines 132-150) are **dead code**.
- **League adjustments** (`meta-ensemble.js:220-237`): small HA/goal-
  expectancy nudges from `league_model_params` (all defaults today).
- **Recalibration** (`meta-ensemble.js:46-144`): post-hoc on final probs —
  1X2 temperature+bias `theta=[0.5998, 0.3894, −0.1539]` (multinomial
  softmax), BTTS Platt `a=0.0986, b=0.1298`, optional per-league residual
  bias with shrinkage `n/(n+200)`. Source: `model_weight_config.
  recalibration` JSONB, fallback `data/calibration/1x2-recal.json`.
  Fitted by `scripts/eval-walk-forward-replay.js` +
  `eval-dump-1x2-records.js` + `fit-1x2-recal.js` + `apply-1x2-recal.js`
  on the 27,314-match research set.
- **Market-odds blend** (`market-feature.js` + `meta-ensemble.js:171-192`):
  devigged *opening* odds blended into 1X2 at `DEFAULT_MARKET_ODDS_WEIGHT=0.15`
  (override `market_odds_weight` in weight config). Leakage guards are
  genuinely good (strictly-pre-kickoff only). **But `ensemble.ts` only
  loads odds when `options.fixtureId` is passed, and no caller passes it**
  (predict route.ts:207, pipeline route.ts:235, settle route.ts:248). →
  `marketOddsApplied` is always null in production. 2,376 fresh odds
  snapshots/day are collected and used for *recommendations* but never for
  probabilities.

### 4.3 Confidence tier

`probabilityTier(prob)` + `applyDataQualityToTier` (`predict/route.ts:245-248`,
`src/lib/prediction/data-quality.ts`) — ELITE ≥0.70 / HIGH ≥0.60 /
MEDIUM ≥0.50 / LOW, capped by data-quality verdict. Current distribution:
LOW 1,515 / MEDIUM 59 / HIGH 98 / ELITE 174. Data-quality components
(history, injury, odds, xG, lineup coverage + freshness) are computed per
fixture and stored in `data_quality_breakdown` — the latest prediction
shows `score=0.455, verdict='insufficient'` with `history_coverage=0`,
`lineup_coverage=0`, `injury_coverage=0.28`, `xg_coverage=0.935`.

---

## 5. Storage — the `predictions` table

Schema (`information_schema` verified): `id, fixture_id, market, selection,
model_probability, confidence_lower/upper, model_version,
training_data_cutoff, features_used, sub_model_probabilities,
model_disagreement, data_quality_score, data_quality_breakdown, result,
created_at, settled_at, feature_snapshot, ensemble_outputs,
market_odds_snapshot, fixture_snapshot, prediction_context, input_snapshot,
feature_version, injury_features_used, injury_snapshot_date,
confidence_tier`.

**Population reality (queried):**

- `model_probability`, `model_version='v2.0-meta-ensemble'`,
  `input_snapshot` (Elo, form, injury summary, data_quality, league_gate),
  `injury_features_used` (1,750/1,846), `data_quality_*`, `confidence_tier`
  — populated.
- `features_used`, `feature_snapshot`, `ensemble_outputs`,
  `market_odds_snapshot`, `fixture_snapshot`, `prediction_context`,
  `training_data_cutoff`, `confidence_lower/upper`, `feature_version` is
  set to static `'ensemble-v1'` — **0 rows populated**. The model's actual
  feature vector is *not* persisted; `ensembleOutputs` is computed
  (`ensemble.ts:536-542`) but the predict route never inserts it. Only on
  *wrong* settlements does the settle cron write `sub_model_probabilities`
  + `features_used.failure_summary` (settle route.ts:333-377).
- **Immutability:** predictions are insert-only except settle updates
  (`result`, `settled_at`, diagnostics). `uq` constraint on
  (fixture, market, selection) + pending-skip logic (predict route.ts:127-149)
  makes reruns idempotent.
- Markets per fixture: ~24 rows (1X2×3, DC×3, OU×10, BTTS×2, DNB×2,
  HomeGoals×2, AwayGoals×2). 1,846 rows ≈ 77 fixtures × 24.
- Per-league coverage: only 9 leagues have predictions (PL, Bundesliga,
  Ligue 1, La Liga, Eredivisie, MLS, Brasileirão, Serie A, Primeira Liga) —
  the Odds-API sport list; no Championship/2nd tiers/UCL despite those
  leagues having historical data.

---

## 6. Settlement

- `checkPredictionOutcome` (`ensemble.ts:604-682`): tri-state
  correct/wrong/**void**/undetermined. Handles 1X2 (incl. 1/x/2 codes),
  OU with exact-line push→void, BTTS, DC (market-vs-selection conflict →
  undetermined), DNB draw→void, HomeGoals/AwayGoals (direction-aware —
  a past bug where `under` was scored as over is fixed), smart_selection
  recursion.
- Settle cron (`settle/route.ts:156-385`): fixtures `status='finished'`
  with scores in last 7 days → score pending predictions → write
  `settlement_events` (audit), upsert `settlement_feed`, update
  `model_performance` (24h window per market), settle `daily_tickets`.
- **But:** finished fixtures end 2026-05-24 and upcoming fixtures are all
  `the-odds-api` with no scores feed → **settle has nothing to settle,
  forever, unless a results source is added.** All 1,846 predictions will
  remain `pending`; `settlement_events`/`settlement_feed`/
  `model_performance` stay empty; learn cron early-returns.

---

## 7. Evaluation

- **Honest baseline harness:** `scripts/eval-walk-forward-replay.js`
  replays the *actual* `worker/models/meta-ensemble.js` over
  `data/research-dataset.json` (27,314 matches, 17 leagues, 2021-07→
  2026-05), rebuilding Elo/form/rest-days exactly as the cron does.
  Output: `data/eval/replay-latest.json` (2026-11-27T12:04) + timestamped
  copies; `data/eval/replay-1x2-records.json` for recalibration fitting.
- **Baseline doc:** `docs/EVALUATION-BASELINE-2026-11.md` — first verified
  numbers; documents the earlier cold-start degeneracy (all predictions
  identical priors when the DB had 0 finished fixtures — now partially
  resolved by the backfill, but see §0.3: 83% still get elo=1500).
- **Dixon-Coles eval:** `data/eval/dixon-coles-*.json` via
  `scripts/eval-dixon-coles.js` — offline only.
- **Learn cron** computes accuracy/Brier/calibration buckets per market
  from settled predictions — correct methodology, but starved (needs
  `result != pending`; currently 0 eligible rows). Also writes draw
  calibration champions (`league_draw_calibration`), competition gates
  (`league_model_gates`), drift status (`model_drift_status`) — all
  currently empty for the same reason.
- **Validate cron** → `validation_results` (0 rows).
- **Admin surfaces:** `/api/v1/admin/model-performance`, `/analytics/*`
  routes read the same (empty) tables.

---

## 8. Improvement loop — what feeds back vs what's monitored

| Mechanism | Writes | Reads back into model? |
|---|---|---|
| `model_weight_config.production_v5` (logistic weights + recalibration JSONB) | offline scripts only (`apply-1x2-recal.js`, train scripts) | **YES** — loaded every predict run (`ensemble.ts:393-420`) |
| `league_model_params` | stale/manual | YES (HA, goal expectancy) — all defaults |
| `league_draw_calibration` champions | learn cron | **NO consumer found** — nothing reads this table in the predict path |
| `league_model_gates` verdicts | learn cron | recorded into `input_snapshot.league_gate` only — explicitly advisory, never gates predictions (predict route.ts:177-185) |
| `model_drift_status` / `cron_alerts` | learn cron | monitoring only — "NO auto model changes" (learn route.ts:354-355) |
| `model_performance` | settle cron | monitoring/admin only |
| `recommendations` (value bets) | predict cron via `syncEnsembleRecommendations` | user-facing, uses odds edge — separate from probabilities |
| `weekly-retrain.js`, `self-learning.js`, python trainers | manual | would update `scoring_config`/weights — not scheduled, effectively dormant |

**Net:** the only automatic feedback into model parameters is *none* —
weights change only when a human runs an offline script. Everything else
is monitoring that currently has no data to monitor.

---

## 9. Answers to the key questions

**Q: Which features are COLLECTED but NOT consumed?**
(Full table in `ODDLY-FEATURE-INVENTORY.md`.) Headline: xG
(`xg_features` 87k rows + `team_feature_profiles.avg_xg*` columns), the
whole structured injury pipeline (`team_injury_features`,
`fixture_injury_features`, `injury_snapshots`, `player_appearances`,
`player_importance` match-level detail), referee profiles/stats,
`team_motivation`, `fixture_congestion`, `team_squad_depth`,
`team_managers`, `fixture_weather`, opening-odds market features
(`market-feature.js` wired but never invoked), Dixon-Coles model,
`h2h` (hardcoded 0.5), confirmed lineups (never collected).

**Q: Which consumed features are stale/empty/unreliable?**
- Elo/form source data ends 2026-05-24; Jun–Oct 2026 season missing →
  83% of predictions get `elo=1500`/empty form (verified in
  `input_snapshot`).
- `player_injury_data`: 64 rows, 16 teams, one source, one fetch — the
  *only* injury signal the model sees.
- `league_model_params`: 8 rows all identical defaults.
- `odds_snapshots`: only ~2 weeks retention, 2 bookmakers.
- `player_appearances`: max match_date 2025-07-27.
- `xg_features` for the 5 biggest leagues ends 2026-05 — current-season
  xG absent even if it were wired.

**Q: Per-market and per-league data sufficiency?**
Research/replay set: 27,314 matches / 17 leagues — sufficient for the
markets modeled. Live DB: predictions exist for only 9 leagues; zero
settled outcomes exist for *any* league, so per-league live evaluation is
currently impossible everywhere.

**Q: Honest baseline?** See `ODDLY-BASELINE-METRICS.md`. Latest replay
(2026-11-27T12:04, post-recalibration): 1X2 argmax 46.5%, BTTS 52.8%,
OU2.5 54.0%, DC 70.3%, DNB 46.5%. Pre-recalibration 1X2 was 41.7% —
*below* the always-Home baseline (43.5%).

---

## 10. File/line evidence index

- Predict cron: `src/app/api/v1/cron/predict/route.ts:43-319` (Elo/form
  build :84-123, idempotency :127-149, ensemble call **without fixtureId**
  :207, insert :241-282)
- Ensemble wrapper: `src/lib/models/ensemble.ts` (buildFeatures :124-192,
  predictMatchEnsemble :238-549, odds opt-in :475-494, settlement
  :560-698)
- Meta-ensemble: `worker/models/meta-ensemble.js` (sub-model orchestration
  :153-329, market-odds blend :171-192, recalibration :46-144,
  league adjust :220-237, market assembly :250-281)
- Market-odds module: `worker/models/market-feature.js` (leakage guards
  :86-205, blend :239-265)
- Sync: `src/lib/sync/odds.ts`, `src/lib/sync/fixtures.ts:254-359`,
  `src/app/api/v1/cron/sync/route.ts:31-159`
- Injury pipeline: `src/lib/injury/feature-engineering.ts:450-633`
- Settle: `src/app/api/v1/cron/settle/route.ts:156-514`
- Learn: `src/app/api/v1/cron/learn/route.ts:70-395`
- Eval: `scripts/eval-walk-forward-replay.js`,
  `docs/EVALUATION-BASELINE-2026-11.md`, `data/eval/replay-latest.json`
- Audit queries: `scripts/audit-prediction-intel.js`,
  `data/audit-prediction-intel-output.txt`
