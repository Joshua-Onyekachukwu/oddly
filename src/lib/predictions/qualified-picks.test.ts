import {
  selectQualifiedPicks,
  normalizeSelection,
  dnbSettlement,
  QualifiedPickInput,
} from "./qualified-picks";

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
    const { tiers, stats } = selectQualifiedPicks([row({ modelProbability: 0.5 })]);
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
    const { tiers } = selectQualifiedPicks([row({ modelProbability: 0.48 })]);
    expect(tiers.Q1).toHaveLength(1);
    expect(tiers.Q1[0].rawProb).toBe(0.48);
    expect(tiers.Q1[0].calibratedProb).toBeGreaterThanOrEqual(0.7);
  });

  it("rejects DNB home below the calibrated bar", () => {
    // raw 0.44 → calibrated ≈ 0.682 < 0.70
    const { tiers } = selectQualifiedPicks([row({ modelProbability: 0.44 })]);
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
    const { tiers, stats } = selectQualifiedPicks([
      row({ fixtureId: "a", selection: "away", modelProbability: 0.9 }),
      row({ fixtureId: "b", selection: "draw", modelProbability: 0.9 }),
      row({ fixtureId: "c", market: "dc", selection: "x2", modelProbability: 0.99 }),
    ]);
    expect(tiers.Q1).toHaveLength(0);
    expect(tiers.Q2).toHaveLength(0);
    expect(tiers.Q3).toHaveLength(0);
    expect(stats.candidatesScanned).toBe(0);
  });
});

describe("selectQualifiedPicks — market agreement & no_market_price", () => {
  it("flags picks without odds as no_market_price but still qualifies them", () => {
    const { tiers } = selectQualifiedPicks([row({ modelProbability: 0.5, odds: null })]);
    expect(tiers.Q1).toHaveLength(1);
    const pick = tiers.Q1[0];
    expect(pick.flags).toContain("no_market_price");
    expect(pick.odds).toBeNull();
    expect(pick.impliedProb).toBeNull();
    expect(pick.agreementOk).toBeNull();
  });

  it("passes the agreement check when |calibrated − 1/odds| ≤ 0.08", () => {
    // calibrated ≈ 0.73; odds 1.40 → implied ≈ 0.714 → diff ≈ 0.016
    const { tiers } = selectQualifiedPicks([
      row({ modelProbability: 0.5, odds: 1.4 }),
    ]);
    expect(tiers.Q1).toHaveLength(1);
    const pick = tiers.Q1[0];
    expect(pick.agreementOk).toBe(true);
    expect(pick.flags).not.toContain("no_market_price");
    expect(pick.impliedProb).toBeCloseTo(1 / 1.4, 5);
  });

  it("drops picks whose calibrated prob disagrees with the market", () => {
    // calibrated ≈ 0.73; odds 2.00 → implied 0.50 → diff 0.23 > 0.08
    const { tiers, stats } = selectQualifiedPicks([
      row({ modelProbability: 0.5, odds: 2.0 }),
    ]);
    expect(tiers.Q1).toHaveLength(0);
    expect(stats.marketAgreementRejected).toBe(1);
    expect(stats.qualifiedPerTier.Q1).toBe(0);
  });

  it("rejects picks just outside the agreement tolerance", () => {
    // calibrated ≈ 0.73; implied 0.64 → odds ≈ 1.5625 → diff ≈ 0.09 > 0.08
    const { tiers, stats } = selectQualifiedPicks([
      row({ modelProbability: 0.5, odds: 1 / 0.64 }),
    ]);
    expect(tiers.Q1).toHaveLength(0);
    expect(stats.marketAgreementRejected).toBe(1);
  });
});

describe("selectQualifiedPicks — DNB push/settlement semantics", () => {
  it("represents a draw as PUSH, never a loss", () => {
    const { tiers } = selectQualifiedPicks([
      row({ modelProbability: 0.5, result: "draw" }),
    ]);
    expect(tiers.Q1[0].settledOutcome).toBe("push");
  });

  it("maps home/away results to win/loss for DNB home", () => {
    const win = selectQualifiedPicks([row({ modelProbability: 0.5, result: "home" })]);
    expect(win.tiers.Q1[0].settledOutcome).toBe("win");
    const loss = selectQualifiedPicks([row({ modelProbability: 0.5, result: "away" })]);
    expect(loss.tiers.Q1[0].settledOutcome).toBe("loss");
  });

  it("leaves settledOutcome null for pending fixtures and non-DNB tiers", () => {
    const pending = selectQualifiedPicks([row({ modelProbability: 0.5 })]);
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
    expect(tiers.Q1).toHaveLength(0);
    expect(tiers.Q2).toHaveLength(0);
    expect(tiers.Q3).toHaveLength(0);
    expect(stats.candidatesScanned).toBe(0);
    expect(stats.qualifiedPerTier).toEqual({ Q1: 0, Q2: 0, Q3: 0 });
    expect(stats.marketAgreementRejected).toBe(0);
  });

  it("ignores non-tier markets entirely", () => {
    const { stats } = selectQualifiedPicks([
      row({ market: "1x2", selection: "home", modelProbability: 0.99 }),
      row({ market: "btts", selection: "yes", modelProbability: 0.99 }),
      row({ market: "ou", selection: "over 2.5", modelProbability: 0.99 }),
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
    const { tiers, stats } = selectQualifiedPicks([
      row({ modelProbability: 0.5 }),
      row({ modelProbability: 0.55 }),
    ]);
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

  it("dnbSettlement treats draw as push for both sides", () => {
    expect(dnbSettlement("home", "draw")).toBe("push");
    expect(dnbSettlement("away", "x")).toBe("push");
    expect(dnbSettlement("home", "1")).toBe("win");
    expect(dnbSettlement("away", "2")).toBe("win");
    expect(dnbSettlement("home", null)).toBeNull();
  });
});
