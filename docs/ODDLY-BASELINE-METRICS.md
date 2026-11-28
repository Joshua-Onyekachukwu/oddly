# ODDLY — Baseline Metrics & Known Weaknesses (2026-11-28)

## 1. What "the model" is

Production = `worker/models/meta-ensemble.js` (`predictMatch`), reached via
`src/lib/models/ensemble.ts` → `cron/predict`. `model_version` on all
1,846 live predictions: `v2.0-meta-ensemble`. Markets emitted per fixture:
1X2 (3), DC (3), OU lines 0.5–4.5 (10), BTTS (2), DNB (2), HomeGoals (2),
AwayGoals (2) ≈ 24 rows.

## 2. Honest out-of-sample numbers (research-set walk-forward replay)

Source: `scripts/eval-walk-forward-replay.js` over
`data/research-dataset.json` — **27,314 finished matches, 17 leagues,
2021-07-23 → 2026-05-24**. Outcome base rates: Home 43.5% / Draw 26.1% /
Away 30.3%. Latest artifact: `data/eval/replay-latest.json`
(generated 2026-11-27T12:04, includes the fitted recalibration).
Narrative: `docs/EVALUATION-BASELINE-2026-11.md`.

| Market | n | Argmax accuracy | 95% CI | Brier | Mean top prob | Notes |
|---|---|---|---|---|---|---|
| 1X2 | 27,314 | **46.5%** | 45.9–47.1 | 0.210 | 0.461 | Pre-recalibration run was **41.7%** — *below* always-Home (43.5%). Recalibration (theta+bias, fitted on tail) recovered ~5pp. Picks: Home 20,819 / Away 6,495 / Draw ~0 |
| DC (best of 1X/X2/12) | 27,314 | 70.3% | 69.7–70.8 | 0.328 | 0.778 | Inherits 1X2 structure |
| OU 0.5 | 27,314 | 92.8% | — | 0.078 | 0.900 | Mostly base-rate (Over 0.5 hits ~93% regardless) |
| OU 1.5 | 27,314 | 67.3% | — | 0.223 | 0.781 | |
| **OU 2.5** | 27,314 | **54.0%** | 53.4–54.6 | 0.265 | 0.636 | Only market with clear standalone signal |
| OU 3.5 | 27,314 | 60.2% | — | 0.261 | 0.763 | |
| OU 4.5 | 27,314 | 73.7% | — | 0.170 | 0.801 | |
| BTTS | 27,314 | 52.8% | 52.2–53.4 | 0.249 | 0.529 | Post-Platt recal; pre-recal was 51.6% with systematic under-rating of Yes (mean P 0.437 vs 52.6% actual) |
| DNB | 27,314 | 46.5% | — | 0.237 | 0.622 | Mirrors 1X2 home/away split |
| HomeGoals O0.5 / O1.5 | 27,314 | 76.8% / 43.3% | — | — | — | O1.5 weak |
| AwayGoals O0.5 / O1.5 | 27,314 | 68.6% / 33.6% | — | — | — | O1.5 very weak |

Recalibration provenance (`model_weight_config.recalibration.honestValidation`,
tail n=5,463): 1X2 acc 47.3% vs 43.7% baseline; multiclass log-loss 1.817 vs
1.863; BTTS log-loss 0.687 vs 0.807, Brier 0.247 vs 0.291.
Per-league 1X2 spread (pre-recal doc): Primeira Liga 48.7%, Eredivisie
47.9% … Ligue 2 36.2%, League Two 37.3%.

## 3. Live-prediction reality (as of 2026-11-28)

- 1,846 predictions, **all `result='pending'`** — zero settled outcomes
  exist, so **no live accuracy/Brier exists at all**.
- 83% (1,534) carry `home_elo=1500` + empty form arrays in
  `input_snapshot` → near-prior probabilities for most fixtures.
- Confidence tiers: LOW 1,515 / MEDIUM 59 / HIGH 98 / ELITE 174.
- Latest sampled `data_quality`: score 0.455, verdict `insufficient`
  (`history_coverage=0`, `lineup_coverage=0`, `injury_coverage=0.28`).
- `league_model_params` all-default; `model_weight_config` is the only
  learned artifact actually in the loop.

## 4. Known weaknesses — ranked by expected impact

1. **No results feed → the entire feedback loop is dead.** Upcoming
   fixtures are all `provider='the-odds-api'`; nothing writes scores for
   them (Odds API sync is odds-only; API-Football free tier can't see the
   current season and keys fixtures by provider+external_id anyway).
   Until fixtures flip to `finished`, settle/learn/validate produce
   nothing and model weights can never update from live outcomes.
   *Severity: existential for the "prediction intelligence" claim.*
2. **Feature vector is ~15 hand-rolled aggregates over stale history.**
   xG (87k rows), structured injuries (800+ rows), referee profiles,
   motivation/congestion/squad-depth, opening odds — all collected, none
   consumed. Meanwhile `h2h` is hardcoded 0.5 and the draw base rate is a
   hand-set 0.25.
3. **1X2 home-win under-prediction.** Pre-recal argmax 41.7% < always-Home
   43.5%; recalibration recovered to ~46.5% on the research tail, but the
   underlying logit still leans away/draw (draw model + adjustProbs
   flattening). Needs re-fit on live data once settlement works.
4. **BTTS calibration** was systematically under-confident on Yes;
   partially fixed by Platt scaling — monitor once live data flows.
5. **Team-identity coverage gap.** Backfill canonical names vs Odds-API
   team names mismatch → 83% of predictions lack Elo/form. This is a
   normalization/aliasing problem (`team_aliases` has only 196 rows), not
   a model problem.
6. **Current-season data absent.** `fixtures` has zero rows 2026-08-01 →
   2026-11-26; player_appearances end 2025-07; top-5-league xG ends
   2026-05. Even a perfect model would run on last-season priors.
7. **Dead/broken code paths:** market-odds blend never invoked (no
   `fixtureId` passed); `cross-model-signals` `fromDraw` never fires
   (key mismatch `modelOutputs.draw`); referee feature branch unreachable
   (`storeData.refereeProfile` never set); `feature-store-loader.js`
   orphaned; Dixon-Coles + NVIDIA engines dormant.
8. **No odds history retention** (~7 days) → cannot train/validate the
   market-odds blend weight or do closing-line/CLV analysis.
9. **Per-league live coverage**: only 9 leagues have predictions; the 8
   other leagues with historical data (Championship, 2nd tiers, UCL,
   etc.) get none.
10. **Missing metrics infra is populated but empty** — Brier exists per
    market in replay; what's missing entirely: live calibration tracking,
    per-market CLV, per-league live gates (tables exist, 0 rows),
    feature-importance tracking (`feature_importance` 0 rows),
    predicted-vs-actual goal distributions.

## 5. What metrics exist vs what's missing

**Exists:** walk-forward argmax accuracy + Wilson CI, Brier, binary
log-loss, multiclass log-loss, calibration buckets, per-league and
recency splits, pick distributions, cold-start probe — all in
`data/eval/replay-*.json`.

**Missing:** any *live* settled metric; per-market calibration curves on
live predictions; odds-vs-model edge realized P&L/CLV; per-feature
ablation on the live path (`worker/feature-ablation.py` exists but is
manual); lineup/injury-aware eval splits; market-specific baselines
(e.g., bookmaker-odds-only benchmark — the strongest practical baseline
for this domain and currently unmeasured because odds aren't blended).
