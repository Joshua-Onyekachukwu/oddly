/**
 * Unit tests for scoreline-derived market probabilities
 * (src/lib/models/scoreline-markets.ts).
 *
 * The production goals model uses independent Poisson lambdas (no
 * Dixon-Coles stage), so several probabilities factor exactly:
 *   P(team scores 0)      = exp(-lambda)
 *   P(home WTN)           = (1 - exp(-lh)) * exp(-la)
 *   P(total >= 3) etc.    = grid marginals (checked for sanity ranges)
 */

import { deriveScorelineMarkets, scoreGrid, SCORELINE_GRID_MAX } from "./scoreline-markets";

function get(rows: ReturnType<typeof deriveScorelineMarkets>, market: string, selection: string) {
  const r = rows.find((x) => x.market === market && x.selection === selection);
  if (!r) throw new Error(`missing ${market}/${selection}`);
  return r.probability;
}

describe("scoreline-markets", () => {
  test("grid is L1-normalized and matches independent Poisson", () => {
    const g = scoreGrid(1.4, 1.1);
    let sum = 0;
    for (const row of g) for (const p of row) sum += p;
    expect(sum).toBeCloseTo(1, 6);
    // P(home=0, away=0) ≈ e^-1.4 * e^-1.1 (grid is a product distribution)
    expect(g[0][0]).toBeCloseTo(Math.exp(-1.4) * Math.exp(-1.1), 3);
  });

  test("clean-sheet probabilities equal Poisson zero-goal probs", () => {
    const lh = 1.4, la = 1.1;
    const rows = deriveScorelineMarkets(lh, la);
    // HomeCleanSheet yes = P(away scores 0) = e^-la
    expect(get(rows, "HomeCleanSheet", "yes")).toBeCloseTo(Math.exp(-la), 3);
    expect(get(rows, "AwayCleanSheet", "yes")).toBeCloseTo(Math.exp(-lh), 3);
    // yes/no pairs are complements
    expect(get(rows, "HomeCleanSheet", "yes") + get(rows, "HomeCleanSheet", "no")).toBeCloseTo(1, 6);
  });

  test("win-to-nil factors exactly under independent Poisson", () => {
    const lh = 1.6, la = 0.9;
    const rows = deriveScorelineMarkets(lh, la);
    const expectedH = (1 - Math.exp(-lh)) * Math.exp(-la);
    const expectedA = (1 - Math.exp(-la)) * Math.exp(-lh);
    expect(get(rows, "HomeWinToNil", "yes")).toBeCloseTo(expectedH, 3);
    expect(get(rows, "AwayWinToNil", "yes")).toBeCloseTo(expectedA, 3);
  });

  test("team totals over 2.5 are sane for typical lambdas", () => {
    // lh=1.4, la=1.1 → total ~ Poisson(2.5): P(total>=3) ≈ 0.46;
    // per-team P(goals>=3) is much smaller.
    const rows = deriveScorelineMarkets(1.4, 1.1);
    const h = get(rows, "HomeGoals", "over_2.5");
    const a = get(rows, "AwayGoals", "over_2.5");
    expect(h).toBeGreaterThan(0.05);
    expect(h).toBeLessThan(0.4);
    expect(a).toBeLessThan(h); // away lambda lower → lower over-2.5 prob
    for (const r of rows) {
      expect(r.probability).toBeGreaterThan(0);
      expect(r.probability).toBeLessThan(1);
    }
  });

  test("emits exactly the new-market set (no duplicates of existing keys)", () => {
    const rows = deriveScorelineMarkets(1.4, 1.1);
    const keys = rows.map((r) => `${r.market}/${r.selection}`).sort();
    expect(keys).toEqual([
      "AwayCleanSheet/no",
      "AwayCleanSheet/yes",
      "AwayGoals/over_2.5",
      "AwayWinToNil/no",
      "AwayWinToNil/yes",
      "HomeCleanSheet/no",
      "HomeCleanSheet/yes",
      "HomeGoals/over_2.5",
      "HomeWinToNil/no",
      "HomeWinToNil/yes",
    ]);
    // grid size sanity
    expect(SCORELINE_GRID_MAX).toBe(8);
  });

  test("invalid lambdas produce no rows", () => {
    expect(deriveScorelineMarkets(undefined, 1.1)).toEqual([]);
    expect(deriveScorelineMarkets(1.4, NaN)).toEqual([]);
    expect(deriveScorelineMarkets(0, 1.1)).toEqual([]);
    expect(deriveScorelineMarkets(-1, 1.1)).toEqual([]);
  });
});
