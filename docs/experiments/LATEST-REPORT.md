# ODDLY — Experiment Report (latest runs)

Generated: 2026-11-28T12:15:46.826Z by `scripts/experiments/report.js`
Registry: `data/experiments/registry.jsonl` — 32 entries across 22 experiment streams.

Conventions: accuracy = argmax (1X2/multiclass) or 0.5-threshold (binary); Brier = mean-per-class multiclass Brier [0,1] (same convention as `eval-dixon-coles.js`); logloss = multiclass/binary log loss. All evaluations are strict walk-forward — chronological, no shuffling, no future data.

## Market: 1X2

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| exp-poisson-6m-v1 (attack/defence rates, 180d window, shrinkK=8) | 27314 | 47.2% [46.6%–47.8%] | 0.2081 | 1.039 | Poisson challenger: acc 47.24%, Brier 0.2081 vs champion 46.44% / 0.2100 — BETTER Brier (probability quality). |
| v2.0-meta-ensemble + 1x2-recal-v1 (production) | 27314 | 46.4% [45.9%–47.0%] | 0.21 | 1.0472 | Champion 1X2: acc 46.44% (CI 45.8–47.0%), Brier 0.2100, logloss 1.0472. |
| baseline-empirical-base-rates | 27314 | 43.5% [43.0%–44.1%] | 0.2167 | 1.0746 | Constant base-rate probs [0.435,0.261,0.303] → acc 43.53% (always picks H). Skill floor for probability forecasts. |
| v2.0-meta-ensemble PRE-recalibration (ablation) | 27314 | 41.7% [41.1%–42.3%] | 0.2168 | 1.0841 | Pre-recal ablation: acc 41.67%, Brier 0.2168 — recalibration effect shown in baselineComparison. |
| market-dixon-coles.js DixonColesTracker (see artifact) | 27314 | 45.0% [44.5%–45.6%] | 0.2255 | 1.1518 | DC argmax acc 45.0% vs champion 46.4%; honest blend gives +~1pp acc on held-out half — candidate for ensemble weight, not a replacement. |
| baseline-always-home | 27314 | 43.5% [43.0%–44.1%] | — | — | always-home: 43.53% — base-rate floor. |
| baseline-always-draw | 27314 | 26.1% [25.6%–26.7%] | — | — | always-draw: 26.14% — base-rate floor. |
| baseline-always-away | 27314 | 30.3% [29.8%–30.9%] | — | — | always-away: 30.33% — base-rate floor. |
| market-implied (bookmaker odds) | — | — | — | — | cannot-test |

### exp-poisson-6m-v1 (attack/defence rates, 180d window, shrinkK=8)

- Notes: Fitted per-match on prior 180 days of scores only; zero deps; team rates shrunk toward 1.348 goals/game. Home advantage emerges from home/away rate splits.
- Baseline comparison: `{"vsChampion":{"accDelta":0.008,"brierDeltaPct":0.9,"loglossDelta":-0.0082}}`

### v2.0-meta-ensemble + 1x2-recal-v1 (production)

- Notes: fin = post-recal production probs (1x2-recal.json tempBias θ=[0.596,0.393,-0.175] + btts Platt). Records are strict walk-forward; no shuffling.
- Baseline comparison: `{"vsPoisson":{"brierDeltaPct":-0.9,"accDelta":-0.008},"vsBaseRateModel":{"brierDeltaPct":3.1}}`

### baseline-empirical-base-rates

- Notes: Predicts empirical outcome frequencies for every match — the honest 'no-skill' probability baseline.
- Baseline comparison: `{"vsChampion":{"brierDeltaPct":3.1}}`

### v2.0-meta-ensemble PRE-recalibration (ablation)

- Notes: Isolates the contribution of data/calibration/1x2-recal.json.
- Baseline comparison: `{"recalDelta":{"acc":0.0477,"brier":0.0068,"logloss":0.0369}}`

### market-dixon-coles.js DixonColesTracker (see artifact)

- Notes: Source: data\eval\dixon-coles-latest.json. Per-match probs NOT stored → paired re-eval impossible; numbers imported as-is.
- Baseline comparison: `{"note":"Paired blend analysis in artifact: 1X2 blend w=0.2 → second-half acc 0.4792 / mcLL 1.0327 vs ensemble-only 0.4685 / 1.0443; DC-only second-half 0.4743 / 1.05.","secondHalf":{"n":13657,"argmaxAccuracy":0.4792,"ci95":[0.4708,0.4876],"multiclassLogLoss":1.0327}}`

### baseline-always-home

- Notes: Argmax-only baseline (no probability forecast → Brier/logloss n/a).
- Baseline comparison: `{"interpretation":"Trivial predictor; accuracy equals outcome base rate."}`

### baseline-always-draw

- Notes: Argmax-only baseline (no probability forecast → Brier/logloss n/a).
- Baseline comparison: `{"interpretation":"Trivial predictor; accuracy equals outcome base rate."}`

### baseline-always-away

- Notes: Argmax-only baseline (no probability forecast → Brier/logloss n/a).
- Baseline comparison: `{"interpretation":"Trivial predictor; accuracy equals outcome base rate."}`

### market-implied (bookmaker odds)

- Notes: odds_snapshots only cover ~2026-11+ (post-dates the 2021-07→2026-05 replay window). Market-implied benchmark needs historical odds; revisit when odds history accumulates.

## Market: BTTS

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| v2.0-meta-ensemble bttsYR (Platt-recalibrated) | 27314 | 52.8% [52.2%–53.4%] | 0.2485 | 0.6901 | Champion BTTS-Yes: acc 52.78%, Brier 0.2485 (raw 0.2958). |
| exp-poisson-6m-v1 BTTS | 27314 | 53.0% [52.4%–53.6%] | 0.2518 | 0.6972 | Poisson BTTS-Yes: acc 53.04%, Brier 0.2518. |
| poisson-6m + dc-tau score grids | 27314 | — | — | — | BTTS: best sub-market btts (dc-tau) acc 53.0%, Brier 0.2516, actualRate 52.6%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### v2.0-meta-ensemble bttsYR (Platt-recalibrated)

- Notes: y=1 iff both teams scored. bttsYR = Platt-recalibrated bttsY.
- Baseline comparison: `{"vsPoissonBtts":{"brierDelta":0.0033,"loglossDelta":0.0071},"rawVsRecal":{"brierDelta":0.0473}}`

### exp-poisson-6m-v1 BTTS

- Notes: P(both score ≥1) from the Poisson goal grid.
- Baseline comparison: `{"vsChampionBtts":{"brierDelta":-0.0033}}`

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.
- Baseline comparison: `{"champion":{"bttsRaw":{"accuracy":0.5157,"brier":0.2958,"logloss":0.8229,"meanP":0.4369,"actualRate":0.5261},"bttsRecal":{"accuracy":0.5278,"brier":0.2485,"logloss":0.6901,"meanP":0.5261,"actualRate":0.5261},"reliabilityRecal":[{"lo":0.4,"hi":0.5,"n":4242,"meanPred":0.4895,"actual":0.4946,"gap":-0.0051,"ci95":[0.4795,0.5096]},{"lo":0.5,"hi":0.6,"n":22549,"meanPred":0.5307,"actual":0.5299,"gap":0.0008,"ci95":[0.5233,0.5364]},{"lo":0.6,"hi":0.7,"n":523,"meanPred":0.6243,"actual":0.6195,"gap":0.0048,"ci95":[0.5772,0.6601]}]}}`

## Market: OU2.5

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| exp-poisson-6m-v1 Over2.5 | 27314 | 54.4% [53.8%–55.0%] | 0.2515 | 0.6972 | Poisson Over2.5: acc 54.38%, Brier 0.2515. |
| v2.0-meta-ensemble o25 | 27314 | 54.0% [53.4%–54.6%] | 0.2649 | 0.7349 | Champion Over2.5: acc 53.96%, Brier 0.2649. |

### exp-poisson-6m-v1 Over2.5

- Notes: P(total > 2.5) from the Poisson goal grid.
- Baseline comparison: `{"vsChampionO25":{"brierDelta":0.0135}}`

### v2.0-meta-ensemble o25

- Notes: y=1 iff total goals > 2.5. NOTE: no recalibration exists for OU in 1x2-recal.json — raw ensemble prob.
- Baseline comparison: `{"vsPoissonO25":{"brierDelta":-0.0135,"loglossDelta":-0.0377}}`

## Market: 1X2-calibration

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| v2.0-meta-ensemble 1X2 calibration-curve | 27314 | — | — | — | Reliability buckets: predicted top-prob decile vs actual argmax accuracy. gap>0 = overconfident. |

### v2.0-meta-ensemble 1X2 calibration-curve

- Notes: Calibration curve of champion argmax confidence — primary input for the 90%-accuracy research track.
- Baseline comparison: `{"vsPoissonCalibration":{"buckets":[{"lo":0.3,"hi":0.4,"n":5651,"meanPred":0.378918741453847,"actual":0.3743,"gap":0.0046,"ci95":[0.3617,0.387]},{"lo":0.4,"hi":0.5,"n":11899,"meanPred":0.4463479878158205,"actual":0.4344,"gap":0.0119,"ci95":[0.4255,0.4433]},{"lo":0.5,"hi":0.6,"n":6317,"meanPred":0.5431593076708104,"actual":0.5284,"gap":0.0147,"ci95":[0.5161,0.5407]},{"lo":0.6,"hi":0.7,"n":2599,"meanPred":0.6415349931147791,"actual":0.6372,"gap":0.0044,"ci95":[0.6185,0.6554]},{"lo":0.7,"hi":0.8,"n":740,"meanPred":0.7356550766266644,"actual":0.7365,"gap":-0.0008,"ci95":[0.7036,0.7669]},{"lo":0.8,`
- Detail: `{"reliabilityBuckets":[{"lo":0.3,"hi":0.4,"n":6348,"meanPred":0.3802198437659598,"actual":0.374,"gap":0.0062,"ci95":[0.3622,0.386]},{"lo":0.4,"hi":0.5,"n":13992,"meanPred":0.4443865955257326,"actual":0.4448,"gap":-0.0004,"ci95":[0.4365,0.453]},{"lo":0.5,"hi":0.6,"n":4794,"meanPred":0.5414388975526767,"actual":0.5509,"gap":-0.0095,"ci95":[0.5368,0.5649]},{"lo":0.6,"hi":0.7,"n":1784,"meanPred":0.6427051630717187,"actual":0.639,"gap":0.0037,"ci95":[0.6164,0.661]},{"lo":0.7,"hi":0.8,"n":396,"meanPred":0.7159900238049685,"actual":0.7727,"gap":-0.0567,"ci95":[0.7289,0.8113]}]}`

## Market: 1X2-qualified

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| v2.0-meta-ensemble 1X2 qualified-accuracy | 27314 | — | — | — | At prob≥0.7 champion covers 1.5% of matches at acc 77.3%. See bands for full curve. |
| v2.0-meta-ensemble fin probs (production_v5) | 27314 | — | — | — | Best 1X2 qualified acc 0.7686 at p>=0.7 (n=631); see bands for full curve. |

### v2.0-meta-ensemble 1X2 qualified-accuracy

- Notes: THE 90%-research dataset: actual win rate per confidence band + coverage at each threshold.
- Detail: `{"probabilityBands":[{"lo":0.4,"hi":0.5,"n":13992,"accuracy":0.44475414522584333,"ci95":[0.4365,0.453],"meanProb":0.4444},{"lo":0.5,"hi":0.6,"n":4794,"accuracy":0.5508969545264915,"ci95":[0.5368,0.5649],"meanProb":0.5414},{"lo":0.6,"hi":0.7,"n":1784,"accuracy":0.6390134529147982,"ci95":[0.6164,0.661],"meanProb":0.6427},{"lo":0.7,"hi":0.8,"n":396,"accuracy":0.7727272727272727,"ci95":[0.7289,0.8113],"meanProb":0.716},{"lo":0.8,"hi":0.9,"n":0},{"lo":0.9,"hi":1,"n":0}],"qualifiedAccuracy":[{"threshold":0.5,"n":6974,"coverage":0.2553,"accuracy":0.586,"ci95":[0.5744,0.5975]},{"threshold":0.55,"n":3937,"coverage":0.1441,"accuracy":0.6287,"ci95":[0.6134,0.6436]},{"threshold":0.6,"n":2180,"coverage":0.0798,"accuracy":0.6633,"ci95":[0.6432,0.6828]},{"threshold":0.65,"n":1098,"coverage":0.0402,"accuracy":0.7186,"ci95":[0.6913,0.7444]},{"threshold":0.7,"n":396,"coverage":0.0145,"accuracy":0.7727,"ci95":[0.7289,0.8113]},{"threshold":0.75,"n":1,"coverage":0,"accuracy":0,"ci95":[0,0.7935]},{"threshold":0.8,"n":0,"coverage":0,"accuracy":null},{"threshold":0.85,"n":0,"coverage":0,"accuracy":null},{"threshold":0.9,"n":0,"coverage":0,"accuracy":null}]}`

### v2.0-meta-ensemble fin probs (production_v5)

- Notes: Re-analysis of data/eval/replay-1x2-records.json — all subsets strictly out-of-sample.

## Market: 1X2-leagues

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| per-league breakdown (top 10) | — | — | — | — | Champion vs Poisson argmax accuracy per league (top 10 by volume). |

### per-league breakdown (top 10)

- Notes: leagueAcc accumulated over aligned matches only.
- Detail: `{"leagues":[{"league":"E1","n":2208,"champAcc":0.4307,"champCi":[0.4102,0.4515],"poisAcc":0.4447,"poisCi":[0.4241,0.4656],"homeWinRate":0.4402},{"league":"E2","n":2208,"champAcc":0.4697,"champCi":[0.4489,0.4905],"poisAcc":0.4769,"poisCi":[0.4561,0.4978],"homeWinRate":0.4348},{"league":"E3","n":2208,"champAcc":0.433,"champCi":[0.4124,0.4537],"poisAcc":0.4289,"poisCi":[0.4084,0.4496],"homeWinRate":0.4257},{"league":"SP2","n":1848,"champAcc":0.4394,"champCi":[0.4169,0.4621],"poisAcc":0.4361,"poisCi":[0.4137,0.4589],"homeWinRate":0.4518},{"league":"T1","n":1750,"champAcc":0.4989,"champCi":[0.4755,0.5223],"poisAcc":0.52,"poisCi":[0.4966,0.5433],"homeWinRate":0.4577},{"league":"B1","n":1547,"champAcc":0.4725,"champCi":[0.4477,0.4974],"poisAcc":0.4771,"poisCi":[0.4523,0.502],"homeWinRate":0.4299},{"league":"P1","n":1530,"champAcc":0.5059,"champCi":[0.4808,0.5309],"poisAcc":0.5248,"poisCi":[0.4998,0.5498],"homeWinRate":0.4327},{"league":"N1","n":1530,"champAcc":0.5046,"champCi":[0.4795,0.5296],"poisAcc":0.5275,"poisCi":[0.5024,0.5524],"homeWinRate":0.4418},{"league":"E0","n":1520,"champAcc":0.5105,"champCi":[0.4854,0.5356],"poisAcc":0.5151,"poisCi":[0.49,0.5402],"homeWinRate":0.4454},{"league":"SP1","n":1520,"champAcc":0.4711,"champCi":[0.4461,0.4962],"poisAcc":0.4816,"poisCi":[0.4565,0.5067],"homeWinRate":0.4493}]}`

## Market: 1X2-periods

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| period split @2025-06-01 | — | — | — | — | Champion 1X2 acc: early 46.34% (n=25847) vs recent 48.19% (n=1467). |

### period split @2025-06-01

- Notes: Same split convention as scripts/eval-walk-forward-replay.js periodStats.

## Market: 1X2-qualified-grid

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| v2.0-meta-ensemble 1X2 grid slices | 27314 | — | — | — | Top grid cell: t0.65\|lgN1 → acc 0.8291 (n=117, CI 0.7507,0.8865). Multiple-comparison risk flagged. |

### v2.0-meta-ensemble 1X2 grid slices

- Notes: Grid: prob threshold x league x pick x gap x year, min n>=100.

## Market: BTTS-No

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| v2.0-meta-ensemble bttsY → No = 1-bttsY | 27314 | — | — | — | BTTS-No best: p>=0.8 → acc 0.5032 (n=3895). |

### v2.0-meta-ensemble bttsY → No = 1-bttsY

- Notes: y=1 iff NOT both teams scored.

## Market: CLEAN-SHEET

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau score grids | 27314 | — | — | — | CLEAN-SHEET: best sub-market away-clean-sheet (poisson-6m) acc 76.8%, Brier 0.1754, actualRate 23.2%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.

## Market: DC

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| derived Double Chance from fin probs | 27314 | — | — | — | Best DC slice: 12 p>=0.8 → acc 0.8807 (n=285). |

### derived Double Chance from fin probs

- Notes: DC probs derived: 1X=h+d, X2=d+a, 12=h+a from post-recal fin.

## Market: EXACT-SCORE

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m score-grid | 27314 | — | — | 2.9437 | Exact score poisson-6m: top-1 12.47% (n=27314), top-5 48.12%, mean top-1 prob 12.39%, Brier(full) 0.9318, logloss 2.9437. |
| dc-tau score-grid | 27314 | — | — | 2.9446 | Exact score dc-tau: top-1 12.22% (n=27314), top-5 47.95%, mean top-1 prob 13.05%, Brier(full) 0.9320, logloss 2.9446. |

### poisson-6m score-grid

- Notes: Score matrix 0..9 goals/team, L1-normalized. Brier = standard multiclass sum over ~81-100 cells. Actual score outside grid counted as p=0 (n=0).
- Baseline comparison: `{"interpretation":"Honest negative expected: football scorelines are near-uniform over ~30 plausible cells; top-1 ~8-12% is typical. Brier/logloss measure distribution quality."}`

### dc-tau score-grid

- Notes: Score matrix 0..9 goals/team, L1-normalized. Brier = standard multiclass sum over ~81-100 cells. Actual score outside grid counted as p=0 (n=0).
- Baseline comparison: `{"interpretation":"Honest negative expected: football scorelines are near-uniform over ~30 plausible cells; top-1 ~8-12% is typical. Brier/logloss measure distribution quality."}`

## Market: MARGIN

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau score grids | 27314 | — | — | — | MARGIN: best sub-market margin-away-by-2 (poisson-6m) acc 91.9%, Brier 0.0734, actualRate 8.1%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.

## Market: ODD-EVEN

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau score grids | 27314 | — | — | — | ODD-EVEN: best sub-market total-even (poisson-6m) acc 50.4%, Brier 0.2500, actualRate 50.4%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.

## Market: OU-LINES

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau score grids | 27314 | — | — | — | OU-LINES: best sub-market over-0.5 (poisson-6m) acc 92.8%, Brier 0.0676, actualRate 92.8%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.
- Baseline comparison: `{"championOver2_5":{"accuracy":0.5396,"brier":0.2649,"logloss":0.7349,"meanP":0.4672,"actualRate":0.5074,"note":"champion stores only the 2.5 line; other lines are grid-model only"}}`

## Market: OU2.5-Under

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| v2.0-meta-ensemble o25 → Under = 1-o25 | 27314 | — | — | — | OU Under best: p>=0.75 → acc 0.553 (n=3850). |

### v2.0-meta-ensemble o25 → Under = 1-o25

- Notes: y=1 iff total goals <= 2.5.

## Market: TEAM-TOTALS

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau score grids | 27314 | — | — | — | TEAM-TOTALS: best sub-market away-over-2.5 (poisson-6m) acc 87.4%, Brier 0.1074, actualRate 12.6%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.

## Market: TICKET-FEASIBILITY

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau + champion | 27314 | — | — | — | At claimed prob>=0.75: 53 market/side combos qualify (n>=30). Top realized acc: dc-tau/over-0.5 YES 92.8%; poisson-6m/over-0.5 YES 92.8%; poisson-6m/margin-away-by-2 NO 91.9%. See probGe75/probGe80 lists. |

### poisson-6m + dc-tau + champion

- Notes: Coverage is fraction of all matches. meanProb = average claimed prob on selections (should be ~0.75-0.95; gap vs acc = calibration error on the high end).

## Market: WIN-TO-NIL

| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |
|---|---|---|---|---|---|
| poisson-6m + dc-tau score grids | 27314 | — | — | — | WIN-TO-NIL: best sub-market away-win-to-nil (dc-tau) acc 84.0%, Brier 0.1307, actualRate 16.0%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis. |

### poisson-6m + dc-tau score grids

- Notes: All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.

## Run history

| runId | ts | entries | experiments |
|---|---|---|---|
| run-2026-11-28T12-04-43-557Z | 2026-11-28T12:04:45.518Z | 17 | EXP-baseline-suite/1x2, EXP-baseline-suite/dixon-coles-1x2, EXP-baseline-suite/btts, EXP-baseline-suite/ou2-5, EXP-baseline-suite/1x2-calibration, EXP-baseline-suite/1x2-qualified, EXP-baseline-suite/1x2-leagues, EXP-baseline-suite/1x2-periods |
| run-ninety-pct-scan | 2026-11-28T12:13:17.374Z | 5 | EXP-ninety-pct-scan/1x2-highconf, EXP-ninety-pct-scan/dc-best, EXP-ninety-pct-scan/bttsno-best, EXP-ninety-pct-scan/ouunder-best, EXP-ninety-pct-scan/grid-top |
| run-2026-11-28T12-15-31-846Z | 2026-11-28T12:15:32.819Z | 10 | scoreline-markets-v1/exact-score, scoreline-markets-v1/margin, scoreline-markets-v1/odd-even, scoreline-markets-v1/team-totals, scoreline-markets-v1/clean-sheet, scoreline-markets-v1/win-to-nil, scoreline-markets-v1/btts, scoreline-markets-v1/ou-lines, scoreline-markets-v1/ticket-feasibility |
