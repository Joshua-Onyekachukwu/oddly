import {
  computeOddsMovement,
  summarizeFixtureMovement,
  movementLabel,
  marketLabel,
  selectionLabel,
  MOVEMENT_STABLE_THRESHOLD,
  STEAM_MIN_DRIFT,
  type OddsSnapshotRow,
  type OddsMovement,
} from "./odds-movement";

const F1 = "fixture-1";
const F2 = "fixture-2";

function snap(
  overrides: Partial<OddsSnapshotRow> & { odds: number; snapshot_time: string }
): OddsSnapshotRow {
  return {
    fixture_id: F1,
    bookmaker: "bet365",
    market: "match_result",
    selection: "home",
    ...overrides,
  };
}

describe("computeOddsMovement", () => {
  it("returns [] for empty input", () => {
    expect(computeOddsMovement([])).toEqual([]);
  });

  it("detects opening and latest odds from earliest/latest snapshots", () => {
    const rows = [
      snap({ odds: 2.5, snapshot_time: "2025-01-01T10:00:00Z" }),
      snap({ odds: 2.2, snapshot_time: "2025-01-02T10:00:00Z" }),
      snap({ odds: 2.0, snapshot_time: "2025-01-03T10:00:00Z" }),
    ];
    const [m] = computeOddsMovement(rows);
    expect(m.openingOdds).toBe(2.5);
    expect(m.latestOdds).toBe(2.0);
    expect(m.snapshotsCount).toBe(3);
    expect(m.firstSeen).toBe("2025-01-01T10:00:00Z");
    expect(m.lastSeen).toBe("2025-01-03T10:00:00Z");
  });

  it("sorts by snapshot_time regardless of input order", () => {
    const rows = [
      snap({ odds: 2.0, snapshot_time: "2025-01-03T10:00:00Z" }),
      snap({ odds: 2.5, snapshot_time: "2025-01-01T10:00:00Z" }),
      snap({ odds: 2.2, snapshot_time: "2025-01-02T10:00:00Z" }),
    ];
    const [m] = computeOddsMovement(rows);
    expect(m.openingOdds).toBe(2.5);
    expect(m.latestOdds).toBe(2.0);
  });

  it("drift sign convention: odds falling = negative driftPct = shortening", () => {
    const rows = [
      snap({ odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ odds: 1.8, snapshot_time: "2025-01-02T00:00:00Z" }),
    ];
    const [m] = computeOddsMovement(rows);
    // (1.8 - 2.0) / 2.0 = -0.1
    expect(m.driftPct).toBeCloseTo(-0.1, 6);
    expect(m.movementDirection).toBe("shortening");
    // implied probs: 1/2.0 = 0.5, 1/1.8 ≈ 0.5556
    expect(m.impliedProbOpen).toBeCloseTo(0.5, 6);
    expect(m.impliedProbLatest).toBeCloseTo(1 / 1.8, 4);
  });

  it("positive drift = drifting", () => {
    const rows = [
      snap({ odds: 1.8, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ odds: 2.0, snapshot_time: "2025-01-02T00:00:00Z" }),
    ];
    const [m] = computeOddsMovement(rows);
    expect(m.driftPct).toBeCloseTo(0.111111, 5);
    expect(m.movementDirection).toBe("drifting");
  });

  it("stable band: |driftPct| <= 2% is 'stable'", () => {
    // 2.00 → 2.03 is +1.5%
    const rows = [
      snap({ odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ odds: 2.03, snapshot_time: "2025-01-02T00:00:00Z" }),
    ];
    const [m] = computeOddsMovement(rows);
    expect(Math.abs(m.driftPct)).toBeLessThanOrEqual(MOVEMENT_STABLE_THRESHOLD);
    expect(m.movementDirection).toBe("stable");
  });

  it("boundary: exactly -2% is shortening, just inside band is stable", () => {
    const atBoundary = computeOddsMovement([
      snap({ odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ odds: 1.96, snapshot_time: "2025-01-02T00:00:00Z" }), // -2%
    ])[0];
    expect(atBoundary.driftPct).toBeCloseTo(-0.02, 6);
    expect(atBoundary.movementDirection).toBe("shortening");

    const inside = computeOddsMovement([
      snap({ odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ odds: 1.97, snapshot_time: "2025-01-02T00:00:00Z" }), // -1.5%
    ])[0];
    expect(inside.movementDirection).toBe("stable");
  });

  it("single snapshot → zero drift, stable", () => {
    const [m] = computeOddsMovement([
      snap({ odds: 1.9, snapshot_time: "2025-01-01T00:00:00Z" }),
    ]);
    expect(m.driftPct).toBe(0);
    expect(m.movementDirection).toBe("stable");
    expect(m.snapshotsCount).toBe(1);
  });

  it("multi-bookmaker: groups across books, uses earliest/latest market-wide", () => {
    // bet365 opens at 2.0, pinnacle opens later at 2.1; latest across both is 1.9.
    const rows = [
      snap({ bookmaker: "bet365", odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ bookmaker: "pinnacle", odds: 2.1, snapshot_time: "2025-01-02T00:00:00Z" }),
      snap({ bookmaker: "bet365", odds: 1.9, snapshot_time: "2025-01-03T00:00:00Z" }),
    ];
    const result = computeOddsMovement(rows);
    expect(result).toHaveLength(1);
    const [m] = result;
    expect(m.openingOdds).toBe(2.0); // earliest across ALL books
    expect(m.latestOdds).toBe(1.9); // latest across ALL books
    expect(m.bookmakerCount).toBe(2);
    expect(m.snapshotsCount).toBe(3);
    expect(m.driftPct).toBeCloseTo(-0.05, 6);
  });

  it("separates movements by fixture, market and selection", () => {
    const rows = [
      snap({ selection: "home", odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ selection: "home", odds: 2.2, snapshot_time: "2025-01-02T00:00:00Z" }),
      snap({ selection: "away", odds: 3.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ selection: "away", odds: 3.5, snapshot_time: "2025-01-02T00:00:00Z" }),
      snap({
        fixture_id: F2,
        selection: "home",
        odds: 1.5,
        snapshot_time: "2025-01-01T00:00:00Z",
      }),
    ];
    const result = computeOddsMovement(rows);
    expect(result).toHaveLength(3);
    expect(result.map((m) => m.fixtureId).sort()).toEqual([F1, F1, F2]);
  });

  it("ignores rows with invalid/missing odds", () => {
    const rows = [
      snap({ odds: 2.0, snapshot_time: "2025-01-01T00:00:00Z" }),
      snap({ odds: null as unknown as number, snapshot_time: "2025-01-02T00:00:00Z" }),
      snap({ odds: NaN, snapshot_time: "2025-01-03T00:00:00Z" }),
      snap({ odds: 1.8, snapshot_time: "2025-01-04T00:00:00Z" }),
    ];
    const [m] = computeOddsMovement(rows);
    expect(m.openingOdds).toBe(2.0);
    expect(m.latestOdds).toBe(1.8);
    expect(m.snapshotsCount).toBe(2);
  });

  it("handles rows with no selection (skipped) and falls back to captured_at", () => {
    const rows: OddsSnapshotRow[] = [
      { fixture_id: F1, market: "match_result", selection: null, odds: 9, snapshot_time: "2025-01-01T00:00:00Z" },
      { fixture_id: F1, market: "match_result", selection: "home", odds: 2.0, captured_at: "2025-01-01T00:00:00Z" },
      { fixture_id: F1, market: "match_result", selection: "home", odds: 1.9, captured_at: "2025-01-02T00:00:00Z" },
    ];
    const result = computeOddsMovement(rows);
    expect(result).toHaveLength(1);
    expect(result[0].firstSeen).toBe("2025-01-01T00:00:00Z");
  });
});

// ---------------------------------------------------------------------------

function mkMovement(overrides: Partial<OddsMovement>): OddsMovement {
  return {
    fixtureId: F1,
    market: "match_result",
    selection: "home",
    openingOdds: 2.0,
    latestOdds: 1.8,
    driftPct: -0.1,
    impliedProbOpen: 0.5,
    impliedProbLatest: 0.555556,
    movementDirection: "shortening",
    snapshotsCount: 3,
    bookmakerCount: 2,
    firstSeen: "2025-01-01T00:00:00Z",
    lastSeen: "2025-01-03T00:00:00Z",
    ...overrides,
  };
}

describe("summarizeFixtureMovement", () => {
  it("empty input → empty summaries", () => {
    expect(summarizeFixtureMovement([])).toEqual([]);
  });

  it("computes counts, avg |drift| and steam signal", () => {
    const movements = [
      mkMovement({ selection: "home", driftPct: -0.05, movementDirection: "shortening" }),
      mkMovement({ selection: "away", driftPct: -0.04, movementDirection: "shortening" }),
      mkMovement({ selection: "draw", driftPct: 0.01, movementDirection: "stable" }),
      mkMovement({ market: "over_under_2.5", selection: "over", driftPct: 0.06, movementDirection: "drifting" }),
    ];
    const [s] = summarizeFixtureMovement(movements);
    expect(s.movementsTracked).toBe(4);
    expect(s.marketsTracked).toBe(2);
    expect(s.shortenedCount).toBe(2);
    expect(s.driftedCount).toBe(1);
    expect(s.stableCount).toBe(1);
    // (0.05+0.04+0.01+0.06)/4 = 0.04
    expect(s.avgAbsDriftPct).toBeCloseTo(0.04, 6);
    expect(s.steamSignal).toBe(true); // 2 selections shortened ≥3%
  });

  it("steam threshold: needs ≥2 selections each shortening ≥3%", () => {
    // Only one strong shortener → no steam.
    const one = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -0.10, movementDirection: "shortening" }),
      mkMovement({ selection: "away", driftPct: -0.01, movementDirection: "stable" }),
      mkMovement({ selection: "draw", driftPct: -0.01, movementDirection: "stable" }),
    ])[0];
    expect(one.steamSignal).toBe(false);

    // Two selections but one only -2.5% (below STEAM_MIN_DRIFT) → no steam.
    const weak = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -0.10, movementDirection: "shortening" }),
      mkMovement({ selection: "away", driftPct: -0.025, movementDirection: "shortening" }),
      mkMovement({ selection: "draw", driftPct: 0, movementDirection: "stable" }),
    ])[0];
    expect(weak.steamSignal).toBe(false);

    // Exactly at the -3% boundary counts.
    const atBoundary = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -STEAM_MIN_DRIFT, movementDirection: "shortening" }),
      mkMovement({ selection: "away", driftPct: -0.05, movementDirection: "shortening" }),
    ])[0];
    expect(atBoundary.steamSignal).toBe(true);
  });

  it("line agreement: unanimous vs mixed vs insufficient", () => {
    const unanimous = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -0.05, movementDirection: "shortening" }),
      mkMovement({ selection: "draw", driftPct: -0.04, movementDirection: "shortening" }),
      mkMovement({ selection: "away", driftPct: -0.06, movementDirection: "shortening" }),
    ])[0];
    expect(unanimous.lineAgreement).toBe("unanimous_shortening");

    const mixed = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -0.05, movementDirection: "shortening" }),
      mkMovement({ selection: "draw", driftPct: 0.05, movementDirection: "drifting" }),
      mkMovement({ selection: "away", driftPct: -0.06, movementDirection: "shortening" }),
    ])[0];
    expect(mixed.lineAgreement).toBe("mixed");

    // Only home tracked → insufficient.
    const partial = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -0.05, movementDirection: "shortening" }),
    ])[0];
    expect(partial.lineAgreement).toBe("insufficient_data");

    // Non-1X2 market only → insufficient.
    const totals = summarizeFixtureMovement([
      mkMovement({ market: "over_under_2.5", selection: "over", driftPct: 0.05, movementDirection: "drifting" }),
      mkMovement({ market: "over_under_2.5", selection: "under", driftPct: -0.05, movementDirection: "shortening" }),
    ])[0];
    expect(totals.lineAgreement).toBe("insufficient_data");
  });

  it("tracks largest shortening/drifting movers", () => {
    const [s] = summarizeFixtureMovement([
      mkMovement({ selection: "home", driftPct: -0.05, movementDirection: "shortening" }),
      mkMovement({ market: "over_under_2.5", selection: "over", driftPct: -0.12, movementDirection: "shortening" }),
      mkMovement({ selection: "away", driftPct: 0.08, movementDirection: "drifting" }),
    ]);
    expect(s.largestShortening).toEqual({
      market: "over_under_2.5",
      selection: "over",
      driftPct: -0.12,
    });
    expect(s.largestDrifting).toEqual({
      market: "match_result",
      selection: "away",
      driftPct: 0.08,
    });
  });

  it("groups summaries per fixture", () => {
    const movements = [
      mkMovement({ fixtureId: F1, selection: "home" }),
      mkMovement({ fixtureId: F2, selection: "home", driftPct: 0.05, movementDirection: "drifting" }),
    ];
    const summaries = summarizeFixtureMovement(movements);
    expect(summaries).toHaveLength(2);
    expect(summaries[0].fixtureId).toBe(F1);
    expect(summaries[1].fixtureId).toBe(F2);
  });
});

// ---------------------------------------------------------------------------

describe("movementLabel", () => {
  it("returns [] when nothing moved", () => {
    const [s] = summarizeFixtureMovement([
      mkMovement({ driftPct: 0, movementDirection: "stable" }),
    ]);
    expect(movementLabel(s)).toEqual([]);
  });

  it("produces shortening/drifting/steam strings", () => {
    const movements = [
      mkMovement({ selection: "home", driftPct: -0.05, movementDirection: "shortening" }),
      mkMovement({ market: "over_under_2.5", selection: "over", driftPct: -0.06, movementDirection: "shortening" }),
      mkMovement({ selection: "draw", driftPct: 0.07, movementDirection: "drifting" }),
      mkMovement({ selection: "away", driftPct: -0.04, movementDirection: "shortening" }),
    ];
    const [s] = summarizeFixtureMovement(movements);
    const labels = movementLabel(s, movements);
    expect(labels.some((l) => l.includes("Steam signal"))).toBe(true);
    expect(labels.some((l) => l.includes("sharp money"))).toBe(true);
    expect(labels.some((l) => l.includes("market cooling"))).toBe(true);
  });
});

describe("marketLabel / selectionLabel", () => {
  it("formats known markets and selections", () => {
    expect(marketLabel("match_result")).toBe("1X2");
    expect(marketLabel("over_under_2.5")).toBe("O/U 2.5");
    expect(marketLabel("btts")).toBe("BTTS");
    expect(selectionLabel("over_under_2.5", "over")).toBe("Over 2.5");
    expect(selectionLabel("match_result", "home")).toBe("Home");
    expect(selectionLabel("double_chance", "1x")).toBe("Home or Draw");
  });
});
