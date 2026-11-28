# Experiment Protocol Template

Copy this checklist for every new experiment under `scripts/experiments/`.
The registry (`data/experiments/registry.jsonl`) is the single source of truth;
`docs/experiments/LATEST-REPORT.md` is generated from it — never hand-edit
the report.

## 1. Hypothesis

One sentence: "Model X will improve metric Y on market Z because …"

Record it in the registry entry's `notes`/`verdict` fields and in the
experiment script header.

## 2. Data & split

- **Source**: which artifact (`data/eval/replay-1x2-records.json`,
  `data/research-dataset.json`, live DB export, …).
- **Chronology**: ALWAYS chronological. Never shuffle. The replay records are
  already leakage-safe (strict walk-forward features) — do not recompute
  features with future data.
- **Splits** (declare in `trainPeriod`/`validPeriod`/`testPeriod`):
  - *Train*: data used to fit any new parameters (e.g. recalibration θ,
    Poisson rates, blend weights).
  - *Valid*: used for model/threshold selection.
  - *Test*: untouched held-out period for the reported numbers.
- If you tune on the full sample, say so — mark metrics as in-sample.
  The Dixon-Coles eval (`scripts/eval-dixon-coles.js`) shows the honest
  pattern: select on first half, report on second half.

## 3. Features

List in `featuresUsed`. Every feature must be computable at prediction time
from data available before kickoff. If you use a stored per-match feature
vector (`f[15]` in the records), document which indices you rely on — see
`scripts/eval-dump-1x2-records.js` for the exact ordering.

## 4. Model

- New file under `scripts/experiments/` (or reuse `worker/models/*` read-only
  if requireable without side effects — check for top-level side effects
  before importing).
- No new npm deps unless justified; pure JS preferred.

## 5. Metrics

Use `scripts/experiments/metrics.js` — do not reimplement:

- `evalMulticlass(probs, yIdx)` — accuracy + Wilson CI, multiclass Brier
  (mean-per-class, same convention as `eval-dixon-coles.js`), logloss.
- `evalBinary(pairs)` — for BTTS/OU/DC/DNB-style markets.
- `reliabilityBuckets(pairs)` — calibration curve.
- `probabilityBands` / `qualifiedAccuracy` — the 90%-research analysis:
  actual win rate per confidence band and coverage at each threshold.
- `bootstrapCI` — optional, deterministic (seeded).

## 6. Acceptance criteria

A challenger is only promoted if ALL hold on the held-out test period:

- **Probability quality**: Brier improves >2% vs champion AND
  multiclass logloss does not regress.
- **Accuracy**: argmax accuracy not worse (Wilson CIs may overlap;
  require point estimate ≥ champion − 0.5pp on n ≥ 500).
- **Calibration**: no confidence band with gap > +5pp (overconfidence)
  on n ≥ 200 per band.
- **Coverage**: evaluated on n ≥ 500 held-out matches (preferably the
  full 27,314 walk-forward set when leakage-safe).

Failed experiments are valid results — record them honestly with verdict
`rejected`/`cannot-test` and the numbers.

## 7. Recording

Append via `scripts/experiments/registry.js`:

```js
registry.append({
  experimentId: "EXP-<name>/<market>",
  runId,                       // shared across all entries of one run
  modelVersion: "…",
  featuresUsed: [...],
  trainPeriod, validPeriod, testPeriod,
  competition: "association-football",
  market: "1X2",               // or BTTS / OU2.5 / DC / DNB / …
  nMatches,
  metrics: { accuracy, ci95, brier, logloss, … },
  baselineComparison: { vsChampion: { … } },
  verdict: "champion|challenger|rejected|cannot-test|baseline",
  notes: "…",
});
```

Then regenerate the report: `node scripts/experiments/report.js`.

## 8. Running tests

`node scripts/experiments/metrics.test.js` — plain node assertions
(jest only picks up `src/**/*.test.ts(x)` per `jest.config.js`).
