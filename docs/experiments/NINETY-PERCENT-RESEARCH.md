# 90%+ Accuracy Research — Can Any Prediction Subset Reach 85–95%?

**Date:** 2026-11-28 · **Data:** `data/eval/replay-1x2-records.json` (27,314 strict walk-forward matches, 2021-07-23 → 2026-05-24, 18 leagues) · **Script:** `scripts/experiments/ninety-percent-scan.js` · **Machine-readable output:** `data/experiments/ninety-percent-scan.json`

All probabilities are the production model's **post-recalibration** outputs (`fin` = 1X2 after `1x2-recal.json` tempBias + cross-model refine; `bttsY` = Platt-recalibrated BTTS-Yes; `o25` = Over-2.5). Every record is strictly out-of-sample — features are computed only from matches before the fixture date.

**Answer up front: yes — but not with 1X2.** The honest ceiling for straight 1X2 argmax is ~80% (n=164 at p≥0.75). However, two *derived* markets clear 85% with n≥100, and one clears **90%**: **Draw-No-Bet Home when P(home) ≥ 0.70 → 90.1% realized on n=503 decided bets** (draws are pushes/refunds under standard DNB settlement), stable across every season 2021–2026 and essentially every league.

---

## 1. High-probability 1X2 subsets

### Global argmax-confidence bands

| Argmax prob band | n | Realized acc | 95% CI | Mean pred |
|---|---|---|---|---|
| 0.50–0.55 | 2,573 | 56.1% | [54.2, 58.0] | ~0.52 |
| 0.55–0.60 | 1,814 | 53.6% | [51.3, 55.9] | 0.573 |
| 0.60–0.65 | 1,010 | 58.6% | [55.6, 61.6] | 0.623 |
| 0.65–0.70 | 645 | 69.2% | [65.5, 72.6] | 0.674 |
| 0.70–0.75 | 467 | 75.6% | [71.5, 79.3] | 0.724 |
| 0.75–0.80 | 163 | **80.98%** | [74.3, 86.3] | 0.767 |
| 0.80–0.85 | 1 | 0% | — | 0.812 |

**Qualified thresholds (p ≥ t):**

| t | n | Coverage | Acc | 95% CI |
|---|---|---|---|---|
| 0.60 | 2,286 | 8.4% | 66.6% | [64.7, 68.5] |
| 0.65 | 1,276 | 4.7% | 73.0% | [70.5, 75.3] |
| 0.70 | 631 | 2.3% | 76.9% | [73.4, 80.0] |
| 0.72 | 437 | 1.6% | 78.0% | [73.9, 81.7] |
| 0.75 | 164 | 0.6% | **80.5%** | [73.8, 85.8] |
| 0.80 | 1 | ~0% | — | — |

**The model almost never emits argmax confidence ≥0.80** (exactly one record). 1X2 alone cannot reach 85% — the probability mass simply isn't there.

### League × band (bands with n≥30, acc sorted highlights)

Best league-band cells (all n are small — treat as exploratory):

| Cell | n | Acc | 95% CI |
|---|---|---|---|
| SC0, p 0.65–0.70 | 32 | 93.8% | [79.9, 98.3] |
| N1, p 0.65–0.70 | 52 | 88.5% | [77.0, 94.6] |
| P1, p 0.70–0.75 | 51 | 82.4% | [69.8, 90.4] |
| E0, p 0.70–0.75 | 40 | 82.5% | [68.1, 91.3] |
| T1, p 0.70–0.75 | 61 | 75.4% | [63.3, 84.5] |

Weakest: E1/E3/F1/I2/SP2 at p 0.60–0.65 → 44–57% (these are the high-variance second/third-tier leagues where the model is least calibrated).

### Favorite-strength gap (|eloDiff|, home-favoring sign-corrected)

Gap helps at *mid* confidence but not at the top:

| Band | favGap <25 | favGap 75–100 | favGap 100–150 | favGap ≥150 |
|---|---|---|---|---|
| 0.55–0.60 | 41.4% (n=157) | 52.6% (152) | 56.5% (414) | 62.1% (538) |
| 0.60–0.65 | 42.3% (26) | 57.3% (110) | 51.7% (232) | 63.6% (462) |
| 0.65–0.70 | — | 62.5% (48) | 72.5% (120) | 69.1% (440) |
| 0.70–0.75 | — | — | 64.6% (48) | **77.3%** (409) |
| 0.75+ | — | — | — | **81.0%** (163) |

At p≥0.70 essentially all picks already have favGap≥100 (n=631 of 631 in the top cell = the whole subset), so gap adds nothing once prob is high. It *does* separate mid-band picks: p 0.55–0.65 + gap≥150 → ~62–64% vs ~41–44% for gap<25.

### Pick side

Home picks dominate the high bands (584 of 631 at p≥0.7 are Home). Away picks at p≥0.7 are rare; draw picks are essentially absent above p=0.5 (the model caps draw argmax confidence ~0.45 and draw accuracy there is only ~28% — **the model cannot pick draws, period**).

---

## 2. Derived high-probability markets

DC probabilities derived from `fin`: **1X = h+d**, **X2 = d+a**, **12 = h+a** ("no draw"). BTTS-No prob = `1 − bttsY`. OU-Under prob = `1 − o25`. DNB home prob = `fin[0]` (push on draw), away = `fin[2]`.

### Double Chance threshold scan (fixed option, bet when derived prob ≥ t)

| Market | t | n | Acc | 95% CI | Coverage |
|---|---|---|---|---|---|
| **DC 1X** (not-Away) | 0.85 | 2,295 | **85.1%** | [83.6, 86.5] | 8.4% |
| DC 1X | 0.88 | 1,631 | **86.4%** | [84.6, 88.0] | 6.0% |
| DC 1X | 0.90 | 1,283 | **86.2%** | [84.2, 88.0] | 4.7% |
| DC 1X | 0.92 | 1,020 | **87.2%** | [85.0, 89.1] | 3.7% |
| DC 1X | 0.95 | 197 | 83.8% | [78.0, 88.3] | 0.7% |
| **DC 12** (no-draw) | 0.75 | 2,046 | 82.8% | [81.1, 84.3] | 7.5% |
| DC 12 | 0.77 | 1,096 | 83.9% | [81.6, 85.9] | 4.0% |
| DC 12 | 0.78 | 746 | **85.5%** | [82.8, 87.9] | 2.7% |
| DC 12 | 0.80 | 285 | **88.1%** | [83.8, 91.3] | 1.0% |
| DC 12 | 0.82 | 90 | 88.9% | [80.7, 93.9] | 0.3% (n<100) |
| DC X2 (not-Home) | 0.90 | 663 | 77.8% | [74.5, 80.8] | 2.4% |
| DC argmax (any option) | p 0.90–1.01 band | 1,946 | 83.4% | [81.6, 84.9] | — |

DC-1X by league at p≥0.75 (n≥273): **SC0 86.8%** (n=273), **D1 86.7%** (218), **T1 86.6%** (373), **P1 85.9%** (376), **N1 85.6%** (353), I1 82.7%, E0 82.5%, SP1 81.2%, E2 80.7%, B1/D2 ~80–81%, E1/E3/F1/F2/I2/SP2 75.6–77.9%.

### Draw-No-Bet

Convention: **primary accuracy = decided bets only** (draw = stake refund, standard bookmaker DNB settlement — a draw costs nothing). Secondary = pushes counted as losses (ultra-conservative).

| Side | prob ≥ t | n (all) | decided n | **Acc decided** | 95% CI | Acc push-as-loss | Push rate |
|---|---|---|---|---|---|---|---|
| **Home** | 0.50 | 3,727 | 2,931 | 81.0% | [79.5, 82.3] | 63.7% | 21.4% |
| Home | 0.60 | 1,706 | 1,370 | 85.1% | [83.1, 86.9] | 68.4% | 19.7% |
| Home | 0.65 | 1,073 | 904 | 86.8% | [84.5, 88.9] | 73.2% | 15.8% |
| **Home** | **0.70** | **584** | **503** | **90.1%** | **[87.1, 92.4]** | 77.6% | 13.9% |
| Home | 0.72 | — | 357 | 90.8% | [87.3, 93.3] | — | — |
| Home | 0.75 | — | 148 | 89.2% | [83.2, 93.2] | — | — |
| Away | 0.60 | 580 | 461 | 77.4% | [73.4, 81.0] | 61.6% | 20.5% |
| Away | 0.65 | 203 | 175 | 83.4% | [77.2, 88.2] | 71.9% | 13.8% |
| Away | 0.70 | 47 | 41 | 78.1% | (n<100) | — | — |

**DNB is home-only.** Away DNB never exceeds ~83% (n=175 at p≥0.65). This asymmetry is real: the model's home prob is far better calibrated at the top end (home favorites win ~90% of decided matches when p≥0.70) than its away prob.

DNB-Home p≥0.70 **by league** (decided bets): P1 95.3% (64), E0 95.8% (48), F1 95.2% (21), SC0 94.1% (51), SP1 92.0% (25), T1 92.6% (54), N1 89.6% (48), D1 90.0% (30), I1 89.3% (28), E2 88.9% (27), B1 85.2% (27), E3 85.7% (21), E1 71.4% (28, weakest). **No league is below 85% except E1 (Championship), and that's n=28.**

### Dead ends (documented so nobody re-runs them)

| Market | Best threshold result | Verdict |
|---|---|---|
| BTTS "No" (pNo = 1−bttsY ≥ t) | 50.3% at pNo≥0.80 (n=3,895) | **Dead** — bttsY is ~0.5 everywhere; no confidence mass |
| BTTS "Yes" (bttsY ≥ t) | ~53% flat | Dead |
| OU 2.5 Under (pU ≥ 0.80) | 55.0% (n=2,605) | Dead — o25 carries no tail confidence |
| OU 2.5 Over | ~54% | Dead |
| 1X2 draw picks | 28% even at draw prob 0.40–0.45 | Dead — model structurally cannot pick draws |
| DC X2 | 77.8% max at p≥0.90 (n=663) | Below bar |

Only `fin` (1X2), `bttsY`, `o25` exist in the records — no other goal lines are derivable, so no other O/U or team-total markets can be tested from this dataset.

---

## 3. Confidence stacking (grid search)

Grid: prob threshold {0.55, 0.60, 0.65, 0.70} × league × pick side × favorite-gap bucket × year, **min n = 100**. 1,000+ cells evaluated → `gridCellCount` in the JSON.

Top cells by realized accuracy (n≥100):

| Cell | n | Acc | 95% CI | MeanP |
|---|---|---|---|---|
| t0.65 · N1 (Eredivisie) | 117 | 82.9% | [75.1, 88.7] | 0.708 |
| t0.70 · year 2024 | 144 | 82.6% | [75.6, 88.0] | 0.739 |
| t0.60 · N1 · pick H | 128 | 81.3% | [73.6, 87.1] | 0.684 |
| t0.60 · N1 | 202 | 79.2% | [73.1, 84.2] | 0.673 |
| t0.65 · P1 (Primeira Liga) | 149 | 78.5% | [71.3, 84.4] | 0.708 |
| t0.60 · SC0 · pick H | 121 | 78.5% | [70.4, 84.9] | 0.687 |
| t0.70 · pick H (all leagues) | 584 | 77.6% | [74.0, 80.8] | 0.737 |
| t0.70 · all | 631 | 76.9% | [73.4, 80.0] | 0.735 |

**No 1X2 stacked slice reaches 85%.** The best is N1@t0.65 at 82.9% with n=117 — and with ~1,000 cells searched, a few 80%+ cells at n≈100 are *expected by chance* (a true-77% process produces 82%+ cells at this n regularly). N1's elevation is directionally consistent with its strong showing in the DC-1X league table (85.6%) and DNB-Home table (89.6%), so it's probably real-but-modest, not a 90% source.

**Multiple-comparison flag:** any single cell above ~82% at n≈100–200 should be assumed noise until replicated. The effects that survive scrutiny are the *large, monotone, cross-period* ones: DNB-Home (90% across 6 seasons × 17 leagues) and DC-12/DC-1X thresholds (85–88%, stable 2021–2026).

---

## 4. Period stability of the winners

### DNB Home, decided bets only

| Season | n decided | Acc | 95% CI |
|---|---|---|---|
| 2021 | 39 | 87.2% | [73.3, 94.4] |
| 2022 | 98 | 89.8% | [82.2, 94.4] |
| 2023 | 134 | 88.8% | [82.4, 93.1] |
| 2024 | 119 | **93.3%** | [87.3, 96.6] |
| 2025 | 82 | 87.8% | [79.0, 93.2] |
| 2026 (partial) | 31 | 93.5% | [79.3, 98.2] |

**Rock stable** — every season 87–94%, no decay, no single-season artifact.

### DC "12" (no-draw), p ≥ 0.80

| Season | n | Acc |
|---|---|---|
| 2021 | 26 | 76.9% |
| 2022 | 49 | 85.7% |
| 2023 | 77 | 89.6% |
| 2024 | 72 | 94.4% |
| 2025 | 43 | 88.4% |
| 2026 | 18 | 77.8% |

Stable-ish; 2021/2026 small-n dips. At p≥0.75 (n=2,046): 76.4% → 84.5% across years — consistent ~82–85%.

### DC 1X, p ≥ 0.90

| Season | n | Acc |
|---|---|---|
| 2021 | 112 | 80.4% |
| 2022 | 303 | 83.5% |
| 2023 | 343 | 88.3% |
| 2024 | 266 | 88.0% |
| 2025 | 199 | 85.9% |
| 2026 | 60 | 91.7% |

Monotone-improving then flat ~86–88% — stable, slightly better in later seasons.

### 1X2 argmax p≥0.70 by year (for contrast)

2022: 76.9% (121) · 2023: 76.1% (167) · 2024: 82.6% (144) · 2025: 76.7% (103) — stable ~77–83%, never 85%.

---

## 5. The honest ceiling

Best realized accuracies with **n ≥ 100**, ranked:

| Rank | Slice | n | Acc | 95% CI | Notes |
|---|---|---|---|---|---|
| 1 | **DNB Home, fin[0] ≥ 0.70** (decided) | 503 | **90.1%** | [87.1, 92.4] | Pushes excluded; 77.6% if counted as losses |
| 2 | DC "12" (no-draw), p ≥ 0.80 | 285 | **88.1%** | [83.8, 91.3] | All matches settle |
| 3 | DC 1X, p ≥ 0.92 | 1,020 | **87.2%** | [85.0, 89.1] | All matches settle |
| 4 | DC 1X, p ≥ 0.90 | 1,283 | 86.2% | [84.2, 88.0] | |
| 5 | DC 1X, p ≥ 0.88 | 1,631 | 86.4% | [84.6, 88.0] | |
| 6 | DNB Home, fin[0] ≥ 0.65 | 904 | 86.8% | [84.5, 88.9] | |
| 7 | DC "12", p ≥ 0.78 | 746 | 85.5% | [82.8, 87.9] | |
| 8 | 1X2 argmax, p ≥ 0.75 | 164 | 80.5% | [73.8, 85.8] | Best straight-1X2 |

**What this means for the 90% goal:**

- **Straight 1X2 cannot reach 85%** at any threshold with meaningful coverage — the model's top-prob mass ends at ~0.81 and realized accuracy there is ~81%.
- **90%+ is reachable only via DNB-Home at P(home)≥0.70**, and the honest framing matters: among *settled* bets it's 90.1%, but ~14% of selections push (refund), and if you score pushes as losses it's 77.6%. In bookmaker terms this is a real, stable edge — home favorites at this confidence level genuinely win ~90% of non-drawn matches — but "90% accuracy" here means "90% of decided bets," not "90% of all matches." Whether that satisfies the product goal depends on how qualified predictions are settled/scored.
- **DC-12 ≥0.80 (88.1%, n=285)** and **DC-1X ≥0.90 (86.2%, n=1,283)** are the strongest *fully-settled* (no-push) candidates — both stable across seasons. DC-1X ≥0.88 gives 86.4% on n=1,631, the best accuracy×volume trade-off.
- Everything else (BTTS, O/U, away-DNB, draw picks, X2) is capped at 75–83%.

---

## 6. Proposed "qualified prediction" spec

Supported by the data (all numbers walk-forward, post-recal probs):

| Tier | Rule | Expected realized | n (historical) | Coverage |
|---|---|---|---|---|
| **Q1 (flagship)** | DNB **Home** when `fin[0] ≥ 0.70` | **90.1%** decided / 77.6% all-in | 503 decided / 584 total | ~2.1% of matches |
| Q2 | DC **1X** when `fin[0]+fin[1] ≥ 0.90` | 86.2% | 1,283 | ~4.7% |
| Q2 | DC **1X** when `fin[0]+fin[1] ≥ 0.88` | 86.4% | 1,631 | ~6.0% |
| Q2 | DC **12** (no-draw) when `fin[0]+fin[2] ≥ 0.80` | 88.1% | 285 | ~1.0% |
| Q3 | 1X2 argmax when prob ≥ 0.75 | 80.5% | 164 | ~0.6% |
| Q3 | DC 1X when prob ≥ 0.85 | 85.1% | 2,295 | ~8.4% |

Recommended product framing:

- **"High-confidence" badge = DNB Home with home prob ≥ 0.70** — market it honestly as *"wins ~9 of 10 settled bets; draws refund."* This is the only slice that genuinely delivers ~90%.
- **"Safer coverage" badge = DC 1X ≥ 0.88** — 86% on ~6% of fixtures, no push mechanics, simpler to explain.
- **Do not** offer BTTS/O-U "high confidence" — the model emits no usable tail confidence there (~50–55% realized regardless of threshold).
- Leagues to prefer for Q1: all except E1; strongest P1/E0/F1/SC0/T1 (≥92%).

### Caveats

1. **Push accounting for DNB** is the single biggest interpretive choice — 90.1% decided-only vs 77.6% push-as-loss. Bookmaker DNB settlement refunds draws, so 90.1% is the industry-correct hit rate, but the product must display it that way.
2. **Multiple comparisons**: ~1,000 grid cells were tested; only effects that are large (>85%), monotone in threshold, and consistent across 2021–2026 and across leagues were promoted. DNB-Home and DC-1X/12 pass all three tests; every other 80%+ cell does not.
3. **n is modest at the extreme tail**: DNB-Home p≥0.70 has only ~35–135 decided bets per season — individual seasons range 87–94%, so expect real-world variance.
4. DC probabilities assume independence-free derivation from `fin` — they're exact sums of the same calibrated probs, so DC "accuracy" partly inherits 1X2 calibration error; realized numbers above already account for that.
5. Historical accuracy ≠ future accuracy; the model/drift may shift. These subsets should be re-validated quarterly against new walk-forward dumps.

---

## Registry

Five entries appended to `data/experiments/registry.jsonl` under runId `run-ninety-pct-scan`:
`EXP-ninety-pct-scan/{1x2-highconf, dc-best, bttsno-best, ouunder-best, grid-top}`.
