/**
 * ODDLY Scoreline-derived markets (scoreline-markets-v1).
 *
 * Derives additional betting-market probabilities from the SAME Poisson
 * goal lambdas the goals model already computes
 * (worker/models/market-goals.js → resultGoals.homeLambda / awayLambda,
 * surfaced on the ensemble result as models.goals.{homeLambda,awayLambda}).
 *
 * Math mirrors scripts/experiments/run-scoreline-markets.js exactly:
 *   - independent Poisson per team (the production goals model applies NO
 *     Dixon-Coles tau — worker/models/market-dixon-coles.js is not wired
 *     into meta-ensemble.predictMatch, so there is no DC adjustment to
 *     replicate here)
 *   - L1-normalized score grid, goals 0..GRID_MAX per team
 *     (GRID_MAX=8, same truncation as market-goals.scoreGrid; tail mass
 *     <1e-6, same justification as the experiment's GRID_N=9)
 *   - market probabilities are grid marginals, identical to
 *     deriveMarkets() in the experiment script.
 *
 * Walk-forward validation (27,314 matches, docs/experiments) found these
 * families reliable at high model probability:
 *   - team totals / team-scores markets @prob>=0.75 → ~78-86% realized
 *   - OU 2.5 is the worst-calibrated line — intentionally NOT emitted here
 *     (the goals model already emits OU_* rows anyway).
 *
 * This module emits ONLY markets that do not already exist as prediction
 * rows (OU_*, BTTS_*, DNB_*, HomeGoals/AwayGoals over_0.5/over_1.5 are all
 * produced by meta-ensemble.allMarkets and must not be duplicated — the
 * uq_prediction_fixture_market_selection constraint would reject the
 * batch). New keys:
 *
 *   HomeGoals_Over_2.5 / AwayGoals_Over_2.5   (team totals — settles via
 *                                             the existing homegoals /
 *                                             awaygoals O/U evaluator)
 *   HomeCleanSheet / AwayCleanSheet  yes|no    (P(opp scores 0))
 *   HomeWinToNil / AwayWinToNil      yes|no    (win & opponent scores 0)
 *
 * Exact-score top-1 is deliberately NOT emitted: 12.5% hit rate makes it
 * useless as a pick (odds-comparison only, per experiment notes).
 */

/** Per-team goal grid truncation — same as market-goals.scoreGrid(maxGoals=8). */
export const SCORELINE_GRID_MAX = 8;

function poissonPmf(lambda: number, k: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let p = Math.exp(-lambda);
  if (k === 0) return p;
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function clampP(p: number): number {
  return Math.min(1 - 1e-6, Math.max(1e-6, p));
}

/**
 * Build the L1-normalized score grid (row = home goals, col = away goals).
 * Identical construction to market-goals.scoreGrid + experiment buildGrid
 * without rho (production ensemble has no Dixon-Coles stage).
 */
export function scoreGrid(
  homeLambda: number,
  awayLambda: number,
  maxGoals: number = SCORELINE_GRID_MAX
): number[][] {
  const grid: number[][] = [];
  let sum = 0;
  for (let i = 0; i <= maxGoals; i++) {
    grid[i] = [];
    for (let j = 0; j <= maxGoals; j++) {
      const p = poissonPmf(homeLambda, i) * poissonPmf(awayLambda, j);
      grid[i][j] = p;
      sum += p;
    }
  }
  if (sum > 0) {
    for (let i = 0; i <= maxGoals; i++) {
      for (let j = 0; j <= maxGoals; j++) grid[i][j] /= sum;
    }
  }
  return grid;
}

export interface ScorelineMarketPrediction {
  /** predictions.market value (e.g. "HomeCleanSheet", "HomeGoals"). */
  market: string;
  /** predictions.selection value (e.g. "yes", "over_2.5"). */
  selection: string;
  /** YES-side probability in (0,1), clamped away from the rails. */
  probability: number;
}

/**
 * Derive scoreline-market predictions from Poisson goal lambdas.
 * Returns [] when lambdas are missing/invalid so callers can no-op safely.
 */
export function deriveScorelineMarkets(
  homeLambda: unknown,
  awayLambda: unknown
): ScorelineMarketPrediction[] {
  const lh = Number(homeLambda);
  const la = Number(awayLambda);
  if (!Number.isFinite(lh) || !Number.isFinite(la) || lh <= 0 || la <= 0) {
    return [];
  }

  const n = SCORELINE_GRID_MAX;
  const g = scoreGrid(lh, la, n);

  // Marginals (same accumulation order as experiment deriveMarkets).
  const hg = new Array(n + 1).fill(0); // P(home goals = i)
  const ag = new Array(n + 1).fill(0); // P(away goals = j)
  let pHomeCS = 0;  // home clean sheet: away scores 0
  let pAwayCS = 0;  // away clean sheet: home scores 0
  let pWTNH = 0;    // home win-to-nil: home>0 & away=0
  let pWTNA = 0;    // away win-to-nil: away>0 & home=0
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const p = g[i][j];
      hg[i] += p;
      ag[j] += p;
      if (j === 0) {
        pHomeCS += p;
        if (i > 0) pWTNH += p;
      }
      if (i === 0) {
        pAwayCS += p;
        if (j > 0) pWTNA += p;
      }
    }
  }

  // Team totals over 2.5 ⇔ goals >= 3 (over line L counts goals > L).
  let pHomeOver25 = 0;
  let pAwayOver25 = 0;
  for (let t = 3; t <= n; t++) {
    pHomeOver25 += hg[t];
    pAwayOver25 += ag[t];
  }

  const out: ScorelineMarketPrediction[] = [
    { market: "HomeGoals", selection: "over_2.5", probability: clampP(pHomeOver25) },
    { market: "AwayGoals", selection: "over_2.5", probability: clampP(pAwayOver25) },
  ];

  // Binary yes/no markets — both sides emitted (BTTS convention) so the
  // NO-side qualified picks validated by the experiment are representable.
  const binary = (
    market: string,
    pYes: number
  ): ScorelineMarketPrediction[] => {
    const p = clampP(pYes);
    return [
      { market, selection: "yes", probability: p },
      // Complement of the CLAMPED yes-prob so the pair sums to 1.
      { market, selection: "no", probability: clampP(1 - p) },
    ];
  };

  out.push(...binary("HomeCleanSheet", pHomeCS));
  out.push(...binary("AwayCleanSheet", pAwayCS));
  out.push(...binary("HomeWinToNil", pWTNH));
  out.push(...binary("AwayWinToNil", pWTNA));

  return out;
}
