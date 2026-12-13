import {
  selectQualifiedPicks,
  normalizeSelection,
  dnbSettlement,
  QualifiedPickInput,
} from "./qualified-picks";

/** Q1 is suspended by default (live/backtest divergence) — tests that
 *  exercise the DNB-home machinery opt back in explicitly. */
const INCLUDE_SUSPENDED = { includeSuspendedTiers: true } as const;

function row(overrides: Partial<QualifiedPickInput>): QualifiedPickInput {
  return {
    fixtureId: "fx-1",
    fixtureLabel: "Arsenal vs Chelsea",
    kickoffTime: "2026-12-01T15:00:00Z",
    market: "dnb",
    selection: "home",
    modelProbability: 0.5,
    ...overrides,
  };
}

describe("selectQualifiedPicks — tier thresholds", () => {
  it("qualifies DNB home (Q1) when the CALIBRATED prob clears 0.70", () => {
    // raw 0.50 → dnb|home calibration maps to ~0.73
    const { tiers, stats } = selectQualifiedPicks(
      [row({ modelProbability: 0.5 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(1);
    expect(tiers.Q2).toHaveLength(0);
    expect(tiers.Q3).toHaveLength(0);
    const pick = tiers.Q1[0];
    expect(pick.tier).toBe("Q1");
    expect(pick.market).toBe("dnb");
    expect(pick.selection).toBe("home");
    expect(pick.rawProb).toBe(0.5);
    expect(pick.calibratedProb).toBeCloseTo(0.73, 5);
    expect(stats.candidatesScanned).toBe(1);
    expect(stats.qualifiedPerTier.Q1).toBe(1);
  });

  it("applies calibration BEFORE gating (raw < 0.70 can still qualify)", () => {
    // raw 0.48 → calibrated ≈ 0.714 ≥ 0.70 → qualifies despite raw < 0.70
    const { tiers } = selectQualifiedPicks(
      [row({ modelProbability: 0.48 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(1);
    expect(tiers.Q1[0].rawProb).toBe(0.48);
    expect(tiers.Q1[0].calibratedProb).toBeGreaterThanOrEqual(0.7);
  });

  it("rejects DNB home below the calibrated bar", () => {
    // raw 0.44 → calibrated ≈ 0.682 < 0.70
    const { tiers } = selectQualifiedPicks(
      [row({ modelProbability: 0.44 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(0);
  });

  it("qualifies DC 12 (Q2) at calibrated ≥ 0.80", () => {
    // raw 0.77 → dc|12 calibration ≈ 0.808 ≥ 0.80
    const { tiers } = selectQualifiedPicks([
      row({ fixtureId: "fx-2", market: "dc", selection: "12", modelProbability: 0.77 }),
    ]);
    expect(tiers.Q2).toHaveLength(1);
    expect(tiers.Q2[0].calibratedProb).toBeGreaterThanOrEqual(0.8);
    expect(tiers.Q2[0].rawProb).toBe(0.77);
  });

  it("rejects DC 12 just below the calibrated bar", () => {
    // raw 0.75 → dc|12 calibration ≈ 0.784 < 0.80
    const { tiers } = selectQualifiedPicks([
      row({ market: "dc", selection: "12", modelProbability: 0.75 }),
    ]);
    expect(tiers.Q2).toHaveLength(0);
  });

  it("accepts aliased DC selections (home_or_away → 12)", () => {
    const { tiers } = selectQualifiedPicks([
      row({
        fixtureId: "fx-3",
        market: "double_chance",
        selection: "Home Or Away",
        modelProbability: 0.85, // dc|12 → ~0.89
      }),
    ]);
    expect(tiers.Q2).toHaveLength(1);
    expect(tiers.Q2[0].market).toBe("dc");
    expect(tiers.Q2[0].selection).toBe("12");
  });

  it("documents the dc|1x calibration cap: Q3 needs ≥0.88 but map tops at ~0.87", () => {
    // raw 0.95 → dc|1x calibration clamps at 0.87 → cannot reach Q3's 0.88
    const { tiers } = selectQualifiedPicks([
      row({ market: "dc", selection: "1x", modelProbability: 0.95 }),
    ]);
    expect(tiers.Q3).toHaveLength(0);
  });

  it("qualifies DC 1X (Q3) when calibration is bypassed (test escape hatch)", () => {
    const { tiers } = selectQualifiedPicks(
      [row({ market: "dc", selection: "1x", modelProbability: 0.9 })],
      { disableCalibration: true }
    );
    expect(tiers.Q3).toHaveLength(1);
    expect(tiers.Q3[0].calibratedProb).toBe(0.9); // passthrough when disabled
    expect(tiers.Q3[0].rawProb).toBe(0.9);
  });

  it("does not qualify away-DNB or draw-DNB (Q1 is home-only per the research)", () => {
    const { tiers, stats } = selectQualifiedPicks(
      [
        row({ fixtureId: "a", selection: "away", modelProbability: 0.9 }),
        row({ fixtureId: "b", selection: "draw", modelProbability: 0.9 }),
        row({ fixtureId: "c", market: "dc", selection: "x2", modelProbability: 0.99 }),
      ],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(0);
    expect(tiers.Q2).toHaveLength(0);
    expect(tiers.Q3).toHaveLength(0);
    expect(stats.candidatesScanned).toBe(0);
  });
});

describe("selectQualifiedPicks — suspended tiers", () => {
  it("gates Q1 off by default: strong DNB home rows emit no pick", () => {
    // raw 0.9 → calibrated ≈ 0.90 ≥ 0.70 — would qualify if not suspended
    const { tiers, stats } = selectQualifiedPicks([row({ modelProbability: 0.9 })]);
    expect(tiers.Q1).toHaveLength(0);
    expect(stats.qualifiedPerTier.Q1).toBe(0);
    // still counted as scanned — the row entered the pipeline
    expect(stats.candidatesScanned).toBe(1);
  });

  it("includeSuspendedTiers re-enables the Q1 machinery", () => {
    const { tiers } = selectQualifiedPicks(
      [row({ modelProbability: 0.5 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(1);
    expect(tiers.Q1[0].tier).toBe("Q1");
  });
});

describe("selectQualifiedPicks — totals tiers (Q4–Q10)", () => {
  it("qualifies OU over_0.5 (Q4) at calibrated ≥ 0.75", () => {
    // Built-in ou|over map caps ~0.59, so use the calibration bypass to
    // exercise the threshold path; production uses DB-fitted champions.
    const { tiers } = selectQualifiedPicks(
      [row({ market: "ou", selection: "over_0.5", modelProbability: 0.8 })],
      { disableCalibration: true }
    );
    expect(tiers.Q4).toHaveLength(1);
    expect(tiers.Q4[0].tier).toBe("Q4");
    expect(tiers.Q4[0].market).toBe("ou");
    expect(tiers.Q4[0].selection).toBe("over_0.5");
    expect(tiers.Q4[0].calibratedProb).toBe(0.8);
  });

  it("rejects OU over_0.5 below the calibrated bar", () => {
    const { tiers } = selectQualifiedPicks(
      [row({ market: "ou", selection: "over_0.5", modelProbability: 0.7 })],
      { disableCalibration: true }
    );
    expect(tiers.Q4).toHaveLength(0);
  });

  it("qualifies OU under_4.5 (Q5) and OU over_1.5 (Q6) at calibrated ≥ 0.70", () => {
    const { tiers } = selectQualifiedPicks(
      [
        row({ fixtureId: "f5", market: "ou", selection: "under_4.5", modelProbability: 0.75 }),
        row({ fixtureId: "f6", market: "ou", selection: "over_1.5", modelProbability: 0.75 }),
      ],
      { disableCalibration: true }
    );
    expect(tiers.Q5).toHaveLength(1);
    expect(tiers.Q5[0].selection).toBe("under_4.5");
    expect(tiers.Q6).toHaveLength(1);
    expect(tiers.Q6[0].selection).toBe("over_1.5");
  });

  it("qualifies HomeGoals over_0.5 (Q7) at calibrated ≥ 0.80", () => {
    // homegoals has no calibration map → calibrated = raw (identity)
    const { tiers } = selectQualifiedPicks([
      row({ market: "HomeGoals", selection: "Over 0.5", modelProbability: 0.85 }),
    ]);
    expect(tiers.Q7).toHaveLength(1);
    expect(tiers.Q7[0].market).toBe("homegoals");
    expect(tiers.Q7[0].selection).toBe("over_0.5");
    expect(tiers.Q7[0].calibratedProb).toBeCloseTo(0.85, 5);
  });

  it("qualifies AwayGoals over_0.5 (Q8) at calibrated ≥ 0.55", () => {
    // awaygoals has no built-in calibration map → calibrated = raw (identity)
    const { tiers } = selectQualifiedPicks([
      row({ market: "AwayGoals", selection: "Over 0.5", modelProbability: 0.6 }),
    ]);
    expect(tiers.Q8).toHaveLength(1);
    expect(tiers.Q8[0].tier).toBe("Q8");
    expect(tiers.Q8[0].market).toBe("awaygoals");
    expect(tiers.Q8[0].selection).toBe("over_0.5");
    expect(tiers.Q8[0].calibratedProb).toBeCloseTo(0.6, 5);
  });

  it("rejects AwayGoals over_0.5 below the calibrated bar", () => {
    const { tiers } = selectQualifiedPicks([
      row({ market: "awaygoals", selection: "over_0.5", modelProbability: 0.54 }),
    ]);
    expect(tiers.Q8).toHaveLength(0);
  });

  it("qualifies AwayWinToNil 'no' (Q9) at calibrated ≥ 0.85", () => {
    // Binary scoreline market — 'no' = away does NOT win to nil.
    // Identity calibration (no map) → calibrated = raw.
    const { tiers } = selectQualifiedPicks([
      row({ market: "AwayWinToNil", selection: "No", modelProbability: 0.9 }),
    ]);
    expect(tiers.Q9).toHaveLength(1);
    expect(tiers.Q9[0].tier).toBe("Q9");
    expect(tiers.Q9[0].market).toBe("awaywintoni" + "l");
    expect(tiers.Q9[0].selection).toBe("no");
    expect(tiers.Q9[0].calibratedProb).toBeCloseTo(0.9, 5);
  });

  it("rejects AwayWinToNil 'yes' and 'no' below the bar", () => {
    const { tiers } = selectQualifiedPicks([
      row({ fixtureId: "a", market: "awaywintoni" + "l", selection: "yes", modelProbability: 0.99 }),
      row({ fixtureId: "b", market: "awaywintoni" + "l", selection: "no", modelProbability: 0.84 }),
    ]);
    expect(tiers.Q9).toHaveLength(0);
  });

  it("qualifies AwayCleanSheet 'no' (Q10) at calibrated ≥ 0.85 — marginal tier", () => {
    const { tiers } = selectQualifiedPicks([
      row({ market: "AwayCleanSheet", selection: "no", modelProbability: 0.88 }),
    ]);
    expect(tiers.Q10).toHaveLength(1);
    expect(tiers.Q10[0].tier).toBe("Q10");
    expect(tiers.Q10[0].market).toBe("awaycleansheet");
    expect(tiers.Q10[0].selection).toBe("no");
  });

  it("does not qualify non-tier totals/scoreline lines", () => {
    const { tiers, stats } = selectQualifiedPicks(
      [
        row({ fixtureId: "a", market: "ou", selection: "over_2.5", modelProbability: 0.99 }),
        row({ fixtureId: "b", market: "ou", selection: "under_3.5", modelProbability: 0.99 }),
        row({ fixtureId: "c", market: "awaygoals", selection: "under_0.5", modelProbability: 0.99 }),
        row({ fixtureId: "d", market: "ou", selection: "over", modelProbability: 0.99 }),
        row({ fixtureId: "e", market: "homecleansheet", selection: "no", modelProbability: 0.99 }),
        row({ fixtureId: "f", market: "homewintoni" + "l", selection: "no", modelProbability: 0.99 }),
      ],
      { disableCalibration: true }
    );
    expect(tiers.Q4).toHaveLength(0);
    expect(tiers.Q5).toHaveLength(0);
    expect(tiers.Q6).toHaveLength(0);
    expect(tiers.Q7).toHaveLength(0);
    expect(tiers.Q8).toHaveLength(0);
    expect(tiers.Q9).toHaveLength(0);
    expect(tiers.Q10).toHaveLength(0);
    expect(stats.candidatesScanned).toBe(0);
  });

  it("flags totals picks without odds as no_market_price", () => {
    const { tiers } = selectQualifiedPicks(
      [row({ market: "ou", selection: "over_0.5", modelProbability: 0.8, odds: null })],
      { disableCalibration: true }
    );
    expect(tiers.Q4).toHaveLength(1);
    expect(tiers.Q4[0].flags).toContain("no_market_price");
    expect(tiers.Q4[0].agreementOk).toBeNull();
    expect(tiers.Q4[0].settledOutcome).toBeNull(); // .5 lines cannot push
  });
});

describe("selectQualifiedPicks — market agreement & no_market_price", () => {
  it("flags picks without odds as no_market_price but still qualifies them", () => {
    const { tiers } = selectQualifiedPicks(
      [row({ modelProbability: 0.5, odds: null })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(1);
    const pick = tiers.Q1[0];
    expect(pick.flags).toContain("no_market_price");
    expect(pick.odds).toBeNull();
    expect(pick.impliedProb).toBeNull();
    expect(pick.agreementOk).toBeNull();
  });

  it("passes the agreement check when |calibrated − 1/odds| ≤ 0.08", () => {
    // calibrated ≈ 0.73; odds 1.40 → implied ≈ 0.714 → diff ≈ 0.016
    const { tiers } = selectQualifiedPicks(
      [row({ modelProbability: 0.5, odds: 1.4 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(1);
    const pick = tiers.Q1[0];
    expect(pick.agreementOk).toBe(true);
    expect(pick.flags).not.toContain("no_market_price");
    expect(pick.impliedProb).toBeCloseTo(1 / 1.4, 5);
  });

  it("drops picks whose calibrated prob disagrees with the market", () => {
    // calibrated ≈ 0.73; odds 2.00 → implied 0.50 → diff 0.23 > 0.08
    const { tiers, stats } = selectQualifiedPicks(
      [row({ modelProbability: 0.5, odds: 2.0 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(0);
    expect(stats.marketAgreementRejected).toBe(1);
    expect(stats.qualifiedPerTier.Q1).toBe(0);
  });

  it("rejects picks just outside the agreement tolerance", () => {
    // calibrated ≈ 0.73; implied 0.64 → odds ≈ 1.5625 → diff ≈ 0.09 > 0.08
    const { tiers, stats } = selectQualifiedPicks(
      [row({ modelProbability: 0.5, odds: 1 / 0.64 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(0);
    expect(stats.marketAgreementRejected).toBe(1);
  });
});

describe("selectQualifiedPicks — DNB push/settlement semantics", () => {
  it("represents a draw as PUSH, never a loss", () => {
    const { tiers } = selectQualifiedPicks(
      [row({ modelProbability: 0.5, result: "draw" })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1[0].settledOutcome).toBe("push");
  });

  it("maps home/away results to win/loss for DNB home", () => {
    const win = selectQualifiedPicks(
      [row({ modelProbability: 0.5, result: "home" })],
      INCLUDE_SUSPENDED
    );
    expect(win.tiers.Q1[0].settledOutcome).toBe("win");
    const loss = selectQualifiedPicks(
      [row({ modelProbability: 0.5, result: "away" })],
      INCLUDE_SUSPENDED
    );
    expect(loss.tiers.Q1[0].settledOutcome).toBe("loss");
  });

  it("leaves settledOutcome null for pending fixtures and non-DNB tiers", () => {
    const pending = selectQualifiedPicks(
      [row({ modelProbability: 0.5 })],
      INCLUDE_SUSPENDED
    );
    expect(pending.tiers.Q1[0].settledOutcome).toBeNull();
    const dc = selectQualifiedPicks([
      row({
        market: "dc",
        selection: "12",
        modelProbability: 0.78,
        result: "draw",
      }),
    ]);
    expect(dc.tiers.Q2[0].settledOutcome).toBeNull();
  });
});

describe("selectQualifiedPicks — edge cases", () => {
  it("returns empty tiers for empty input", () => {
    const { tiers, stats } = selectQualifiedPicks([]);
    for (const t of ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8", "Q9", "Q10"] as const) {
      expect(tiers[t]).toHaveLength(0);
    }
    expect(stats.candidatesScanned).toBe(0);
    expect(stats.qualifiedPerTier).toEqual({
      Q1: 0, Q2: 0, Q3: 0, Q4: 0, Q5: 0, Q6: 0, Q7: 0, Q8: 0, Q9: 0, Q10: 0,
    });
    expect(stats.marketAgreementRejected).toBe(0);
  });

  it("ignores non-tier markets entirely", () => {
    const { stats } = selectQualifiedPicks([
      row({ market: "1x2", selection: "home", modelProbability: 0.99 }),
      row({ market: "btts", selection: "yes", modelProbability: 0.99 }),
      row({ market: "ou", selection: "over 2.5", modelProbability: 0.99 }),
      row({ market: "awaygoals", selection: "under_0.5", modelProbability: 0.99 }),
      row({ market: "homecleansheet", selection: "yes", modelProbability: 0.99 }),
    ]);
    expect(stats.candidatesScanned).toBe(0);
  });

  it("ignores invalid probabilities", () => {
    const { stats } = selectQualifiedPicks([
      row({ modelProbability: 0 }),
      row({ fixtureId: "f2", modelProbability: 1 }),
      row({ fixtureId: "f3", modelProbability: NaN }),
    ]);
    expect(stats.candidatesScanned).toBe(0);
  });

  it("dedupes repeated (fixture, market, selection) rows", () => {
    const { tiers, stats } = selectQualifiedPicks(
      [row({ modelProbability: 0.5 }), row({ modelProbability: 0.55 })],
      INCLUDE_SUSPENDED
    );
    expect(tiers.Q1).toHaveLength(1);
    expect(stats.candidatesScanned).toBe(1);
  });
});

describe("normalizeSelection / dnbSettlement helpers", () => {
  it("normalizes DNB selections", () => {
    expect(normalizeSelection("dnb", "Home")).toBe("home");
    expect(normalizeSelection("draw_no_bet", "1")).toBe("home");
    expect(normalizeSelection("dnb", "away")).toBe("away");
    expect(normalizeSelection("dnb", "draw")).toBeNull();
  });

  it("normalizes DC selections", () => {
    expect(normalizeSelection("dc", "12")).toBe("12");
    expect(normalizeSelection("dc", "1_x")).toBe("1x");
    expect(normalizeSelection("dc", "Draw Away")).toBe("x2");
    expect(normalizeSelection("dc", "bogus")).toBeNull();
  });

  it("normalizes totals selections (ou/homegoals/awaygoals)", () => {
    expect(normalizeSelection("ou", "over_0.5")).toBe("over_0.5");
    expect(normalizeSelection("OU", "Under 4.5")).toBe("under_4.5");
    expect(normalizeSelection("homegoals", "Over 0.5")).toBe("over_0.5");
    expect(normalizeSelection("over_under", "over_2.5")).toBe("over_2.5");
    expect(normalizeSelection("ou", "over")).toBeNull();
    expect(normalizeSelection("ou", "yes")).toBeNull();
  });

  it("normalizes binary scoreline selections (yes/no)", () => {
    expect(normalizeSelection("AwayCleanSheet", "No")).toBe("no");
    expect(normalizeSelection("awaycleansheet", "yes")).toBe("yes");
    expect(normalizeSelection("AwayWinToNil", "no")).toBe("no");
    expect(normalizeSelection("awaywintoni" + "l", "YES")).toBe("yes");
    expect(normalizeSelection("homecleansheet", "maybe")).toBeNull();
    expect(normalizeSelection("awaywintoni" + "l", "over_0.5")).toBeNull();
  });

  it("dnbSettlement treats draw as push for both sides", () => {
    expect(dnbSettlement("home", "draw")).toBe("push");
    expect(dnbSettlement("away", "x")).toBe("push");
    expect(dnbSettlement("home", "1")).toBe("win");
    expect(dnbSettlement("away", "2")).toBe("win");
    expect(dnbSettlement("home", null)).toBeNull();
  });
});
