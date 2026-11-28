# ODDLY — Ranked Improvement Opportunities (2026-11-28)

Ranked by (expected accuracy/robustness impact ÷ effort). Each item is
labeled:

- **[WIRE]** — data already in DB, just connect it to `features`.
- **[FIX]** — broken/miswired existing code or data flow.
- **[NEW-DATA]** — requires a new collector/feed.
- **[MODEL]** — requires model/training work.

Prerequisite for almost everything: **the loop must close** — without
settled outcomes there is no honest feedback regardless of features.

---

## Tier 0 — Make the system measurable (do first)

### 1. [NEW-DATA][FIX] Add a results/scores feed for upcoming fixtures — *critical*
All 160 upcoming fixtures are `provider='the-odds-api'` and nothing writes
their scores. Options: The Odds API has a `/scores` endpoint (same key,
cheap); or a paid API-Football tier; or Football-Data.co current season.
Writer must update `fixtures.status/home_score/away_score` keyed on the
**odds-api fixture id** (team+kickoff fuzzy match, ±3h window already
exists in `src/lib/sync/odds.ts:19`). Until this lands, settle/learn/
validate/gates/drift/model_performance stay permanently empty and every
"improvement" below is unverifiable live.
*Impact: existential. Effort: small-medium (one sync module + cron hook).*

### 2. [FIX] Persist the actual feature vector on predictions
`feature_snapshot`, `ensemble_outputs`, `features_used`,
`market_odds_snapshot`, `fixture_snapshot`, `prediction_context` columns
exist but are **0% populated**; `ensemble.ts` already builds
`result.featureSnapshot`/`ensembleOutputs` (:501-542) — the predict route
simply doesn't insert them. Without this, post-hoc "which feature drove
this pick" and any real feature-importance learning is impossible.
*Impact: high (enables everything downstream). Effort: trivial.*

### 3. [FIX] Fix team-identity coverage (83% of predictions get elo=1500)
Backfill `canonical_name`s (football-data.org style) don't match
Odds-API team names for most current fixtures. Expand `team_aliases`
(196 rows today) via a normalization pass over the 160 scheduled fixtures,
or key Elo/form on `teams.id` instead of names end-to-end.
*Impact: high — restores team signal for most predictions. Effort: small-medium.*

---

## Tier 1 — Wire data that already exists [WIRE]

### 4. [WIRE] Pass `fixtureId` (+kickoff) into `predictMatchEnsemble` → activate opening-odds blend
One-line change at `predict/route.ts:207` and `pipeline/route.ts:235`.
`market-feature.js` already has strict pre-kickoff leakage guards and a
conservative 15% blend weight. Caveat from its own comments: the blend is
**unvalidated** — pair with item 12 (odds retention) before raising the
weight. Even at 15% this injects the single strongest known predictor
(bookmaker prices) into 1X2.
*Impact: potentially large (market odds are the best single feature in
football prediction). Effort: trivial to wire; needs eval to size weight.*

### 5. [WIRE] Feed `team_injury_features`/`fixture_injury_features` into `features`
The daily sync cron already computes rich per-fixture injury features
(availability %, missing starters/key players by position, impact scores,
freshness) — `getInjuryFeaturesForPrediction()` returns them at
`predict/route.ts:215` but they're only JSONB-audited. Map
`injury_impact_score`, `missing_key_players`, `availability_pct` onto
`homeInjuryImpact`/`awayInjuryImpact` (replacing or augmenting the
64-row `player_injury_data` scrape).
*Impact: medium-high — injuries are a real edge source, currently ~zero.
Effort: small.*

### 6. [WIRE] Consume `xg_features`/`team_feature_profiles` xG columns
`market-goals.js:81-111` already implements the xG lambda branch and
`market-btts.js:57-66` the xG BTTS tweak — they just need
`features.homeXG/homeXGA/homeXGHome/homeXGLast5/awayXG…`. Two paths:
(a) populate `storeData.teamProfiles` in `ensemble.ts` and extend
`feature-store-loader.js` (already maps these columns — it's just not
imported); or (b) call `src/lib/xg/team-xg.ts` (written for exactly this,
documented as dormant). Blocker: top-5-league xG ends 2026-05 — pair with
item 9 to get current-season xG.
*Impact: medium-high for OU/BTTS. Effort: small-medium.*

### 7. [WIRE] Populate `storeData.refereeProfile` + referee features
`referee_feature_profiles` (113 rows) exists; `market-1x2.js:91-102`
already has referee terms; `fixtures.referee_name/referee_id` columns
exist. Wire fixture→referee lookup → `features.refereeHomeBias` etc.
*Impact: low-medium. Effort: small.*

### 8. [WIRE] Implement real H2H (currently hardcoded 0.5 with weight 0.17)
`fixtures` has full history — compute last-N meetings home/draw/away rates
per team pair in the Elo replay pass (it's already scanning 2,000
finished fixtures). Replace `h2h: 0.5`.
*Impact: low-medium (weight is significant but signal is weak). Effort: small.*

### 9. [WIRE] Use the in-flight contextual tables once populated
`team_motivation` (328), `fixture_congestion` (150), `team_squad_depth`
(155) are fresh — currently UI-only. Congestion (matches/minutes in 14d,
midweek European) is a genuinely useful fatigue/rotation signal that could
replace or augment the crude rest-day buckets; motivation (title/relegation
pressure) is a known draw/win modifier. Requires: finish
`ingest-managers.ts`, run `ingest-weather.ts`, then add features + retrain
weights (items below).
*Impact: medium. Effort: medium (feature plumbing + weight refit).*

---

## Tier 2 — Fix evaluation & learning so improvements are provable [FIX]/[MODEL]

### 10. [FIX] Make `learn` cron actually learn (or admit it's monitoring)
Today it computes metrics and writes gates/drift/draw-calibration — but
**nothing reads `league_draw_calibration` back**, gates are advisory-only,
and weights never update. Either (a) wire champion calibration into
`applyRecalibration`/draw model, or (b) explicitly scope learn to
monitoring and move weight updates to the offline retrain path
(`weekly-retrain.js` is manual — schedule it or replace with the
walk-forward fitter that produced `production_v5`).
*Impact: high for the "intelligence" claim. Effort: medium.*

### 11. [MODEL] Refit `model_weight_config` + recalibration on live settled data
Once item 1 lands and ~4-8 weeks of settlements accumulate, re-run
`scripts/eval-walk-forward-replay.js`-style fitting against *live DB*
fixtures (not just the research set) so weights reflect current squads/
leagues. Also re-fit per-league biases (`league_overrides` mechanism
already exists in `meta-ensemble.js:73-144`).
*Impact: high long-term. Effort: medium (harness exists).*

### 12. [FIX] Retain odds history for training/eval
`odds_snapshots` keeps ~7 days. Persist closing lines + opening lines
per fixture (archive cron currently trims) so the market-odds blend
weight and CLV tracking (`worker/clv-tracker.js`, dormant) become
measurable. Without this, item 4's weight stays a guess.
*Impact: medium-high (enables market-feature validation + CLV). Effort: small.*

### 13. [MODEL] Add the market-odds-only benchmark to eval
The honest baseline every bookmaker-beating claim needs: devigged closing
(or opening) odds alone as a predictor. `eval-walk-forward-replay.js`
should score "always take the favorite / market implied argmax" so model
lift over market is quantified. Currently unmeasured.
*Impact: medium (measurement honesty). Effort: small once odds history exists.*

---

## Tier 3 — New data that would add real signal [NEW-DATA]

### 14. [NEW-DATA] Current-season xG + player event data
Top-5 European leagues' `xg_features` stop at 2026-05; `player_appearances`
at 2025-07. Re-run `ingest-xg.cjs`/`collect-statsbomb` against the current
season (Understat/StatsBomb/FBref). This unblocks item 6 and enables
lineup/injury-xG interaction features.
*Impact: medium-high. Effort: medium (collectors exist; need current-season mapping).*

### 15. [NEW-DATA] Confirmed lineups (~1h before kickoff)
`lineup_coverage=0` on every prediction; predicted-lineups worker exists
but writes nowhere the model reads. Lineups are the strongest short-term
injury/rotation signal. Needs a lineup source (API-Football paid tier or
Sports APIs) + a `fixture_lineups` table + feature wiring.
*Impact: medium-high for late predictions. Effort: medium-high.*

### 16. [NEW-DATA] Broader injury source + freshness SLA
`player_injury_data` = 64 rows/16 teams/one scrape. The structured
`team_injury_features` pipeline is better but starved by
`player_availability` (64 rows). Add a second source (e.g., API-Football
injuries endpoint on paid tier, or rss/injury-site scrapers already
sketched in `scripts/collect-injuries*.js`) and schedule it.
*Impact: medium. Effort: medium.*

### 17. [NEW-DATA] More leagues / more bookmakers
Predictions cover only the 10 Odds-API sports; odds come from just
Pinnacle+Betway. More bookmakers → better devig consensus and market
features; more leagues → more training data per `league_model_params`.
*Impact: low-medium. Effort: low (config) but quota-limited.*

---

## Explicitly NOT recommended (evidence says low value)

- **NVIDIA LLM engine / Dixon-Coles revival**: dormant for good reason —
  LLM adds latency/cost without proven edge; DC is evaluated offline
  (`data/eval/dixon-coles-*.json`) and isn't in the ensemble. Revisit only
  if DC shows lift in replay.
- **Auto-retraining inside the learn cron**: with <8 weeks of live
  settlements, online weight updates would chase noise. Keep learning
  offline + walk-forward until live n is sufficient.
- **More feature tables before wiring**: motivation/congestion/squad-depth
  already exist unused — adding *more* collected-but-unread data increases
  the gap, not the accuracy.

## Suggested sequencing

1. Results feed (item 1) + persist feature snapshots (item 2) + team-alias
   fix (item 3) — unblocks measurement.
2. Wire odds blend (item 4) + injury features (item 5) + xG (item 6,
   pending current-season ingest) — biggest accuracy-per-effort.
3. Odds retention + market benchmark (items 12-13) — proves whether the
   model beats the market at all.
4. Refit weights on live data (item 11) once settlement history exists.
