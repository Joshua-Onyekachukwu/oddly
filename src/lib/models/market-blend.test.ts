/**
 * Wiring tests for the opening-odds market blend and real H2H features in
 * predictMatchEnsemble (src/lib/models/ensemble.ts).
 *
 * Bug 1: callers never passed options.fixtureId, so the leakage-guarded
 * market-feature path in ensemble.ts was dead code — opening odds never
 * blended. These tests prove the blend activates with fixtureId, respects
 * model_weight_config.market_odds_weight, and stays leakage-safe.
 *
 * Bug 5: h2h was hardcoded 0.5 and the 1X2 draw base was flat 0.25.
 */

// ── Supabase mock: chainable query builder returning per-table fixtures ──
const mockTableData: Record<string, { rows?: any[]; single?: any }> = {};

function mockMakeQuery(table: string): any {
  const q: any = {
    select: () => q,
    eq: () => q,
    neq: () => q,
    not: () => q,
    in: () => q,
    is: () => q,
    gte: () => q,
    lte: () => q,
    lt: () => q,
    gt: () => q,
    order: () => q,
    limit: () => q,
    range: () => q,
    maybeSingle: async () => ({ data: mockTableData[table]?.single ?? null, error: null }),
    single: async () => ({ data: mockTableData[table]?.single ?? null, error: null }),
    then: (resolve: any, reject?: any) =>
      Promise.resolve({ data: mockTableData[table]?.rows ?? [], error: null }).then(resolve, reject),
  };
  return q;
}

jest.mock("@supabase/supabase-js", () => ({
  createClient: jest.fn(() => ({ from: (t: string) => mockMakeQuery(t) })),
}));

import {
  predictMatchEnsemble,
  resetBatchCaches,
  getH2HStats,
} from "./ensemble";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const m1x2 = require("../../../worker/models/market-1x2.js");

const KICKOFF = "2026-12-01T15:00:00Z";
const KICKOFF_MS = new Date(KICKOFF).getTime();
const H = 3600_000;

const ELO = { arsenal: 1650, chelsea: 1580 };
const FORM = {
  arsenal: [
    { gf: 2, ga: 0, isHome: true },
    { gf: 1, ga: 1, isHome: false },
    { gf: 3, ga: 1, isHome: true },
  ],
  chelsea: [
    { gf: 1, ga: 1, isHome: true },
    { gf: 0, ga: 1, isHome: false },
    { gf: 2, ga: 2, isHome: true },
  ],
};

// Opening board 48h before kickoff: home 2.00 / draw 3.40 / away 4.00
const OPENING_ROWS = [
  { fixture_id: "fx1", bookmaker: "bet365", market: "match_result", selection: "home", odds: 2.0, snapshot_time: new Date(KICKOFF_MS - 48 * H).toISOString() },
  { fixture_id: "fx1", bookmaker: "bet365", market: "match_result", selection: "draw", odds: 3.4, snapshot_time: new Date(KICKOFF_MS - 48 * H).toISOString() },
  { fixture_id: "fx1", bookmaker: "bet365", market: "match_result", selection: "away", odds: 4.0, snapshot_time: new Date(KICKOFF_MS - 48 * H).toISOString() },
];

function seedTables(oddsRows: any[], weightConfig: any = { market_odds_weight: 0.5 }) {
  mockTableData.fixtures = { rows: [] }; // rest-days lookup
  mockTableData.model_weight_config = { single: weightConfig };
  mockTableData.player_injury_data = { rows: [] };
  mockTableData.odds_snapshots = { rows: oddsRows };
  mockTableData.leagues = { single: null };
  mockTableData.league_model_params = { single: null };
}

beforeEach(() => {
  resetBatchCaches();
  for (const k of Object.keys(mockTableData)) delete mockTableData[k];
});

describe("predictMatchEnsemble — opening-odds market blend", () => {
  test("blend activates when fixtureId + pre-kickoff odds are provided", async () => {
    seedTables(OPENING_ROWS);
    const withOdds = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF,
      { fixtureId: "fx1" }
    );
    expect(withOdds).not.toBeNull();
    expect(withOdds!.featureSnapshot.hasMarketOdds).toBe(true);
    expect(withOdds!.models.marketOdds).not.toBeNull();
    expect(withOdds!.models.marketOdds.weight).toBe(0.5);
    expect(withOdds!.marketOddsSnapshot).not.toBeNull();
    expect(withOdds!.marketOddsSnapshot!.blendWeight).toBe(0.5);
    expect(withOdds!.marketOddsSnapshot!.impliedHome).toBeGreaterThan(0);
    // features_used carries the marketImplied* fields actually consumed
    expect(withOdds!.featuresUsed!.marketImpliedHome).toBeGreaterThan(0);
  });

  test("blend changes 1X2 probabilities vs no-fixtureId call", async () => {
    seedTables(OPENING_ROWS);
    const withOdds = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF,
      { fixtureId: "fx1" }
    );
    const without = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF
    );
    expect(without!.featureSnapshot.hasMarketOdds).toBe(false);
    expect(without!.models.marketOdds).toBeNull();
    const m1 = withOdds!.markets["1X2_Home"];
    const m2 = without!.markets["1X2_Home"];
    // Market implied home (~0.47 devigged) vs model home — blend must move it.
    expect(m1).not.toBeCloseTo(m2, 3);
  });

  test("LEAKAGE-SAFE: post-kickoff-only odds produce no blend", async () => {
    const postKickoff = OPENING_ROWS.map((r) => ({
      ...r,
      snapshot_time: new Date(KICKOFF_MS + 2 * H).toISOString(),
    }));
    seedTables(postKickoff);
    const res = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF,
      { fixtureId: "fx1" }
    );
    expect(res).not.toBeNull();
    expect(res!.featureSnapshot.hasMarketOdds).toBe(false);
    expect(res!.models.marketOdds).toBeNull();
    expect(res!.marketOddsSnapshot).toBeNull();
  });

  test("missing fixtureId → no odds query effect (backwards compatible)", async () => {
    seedTables(OPENING_ROWS);
    const res = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF
    );
    expect(res!.featureSnapshot.hasMarketOdds).toBe(false);
    expect(res!.featuresUsed!.marketImpliedHome).toBeUndefined();
  });
});

describe("predictMatchEnsemble — real H2H", () => {
  test("options.h2h flows into featuresUsed and featureSnapshot", async () => {
    seedTables([]);
    const h2h = { meetings: 6, homeWinRate: 0.83, drawRate: 0.0 };
    const res = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF,
      { h2h }
    );
    expect(res).not.toBeNull();
    expect(res!.featuresUsed!.h2h).toBeCloseTo(0.83, 5);
    expect(res!.featuresUsed!.h2hDrawRate).toBe(0.0);
    expect(res!.featuresUsed!.h2hMeetings).toBe(6);
    expect(res!.featureSnapshot.h2h).toEqual(h2h);
  });

  test("absent h2h → neutral 0.5 prior preserved", async () => {
    seedTables([]);
    const res = await predictMatchEnsemble(
      "Arsenal", "Chelsea", undefined, ELO, FORM, KICKOFF
    );
    expect(res!.featuresUsed!.h2h).toBe(0.5);
    expect(res!.featureSnapshot.h2h).toBeNull();
  });

  test("getH2HStats orientation: home team wins counted correctly", () => {
    // Pair key is sorted; simulate 4 meetings where "arsenal" won 3, drew 1.
    const h2hMap: any = {
      "arsenalchelsea": { meetings: 4, draws: 1, winsFirst: 3, winsSecond: 0 },
    };
    // arsenal < chelsea → arsenal is "first"
    const s1 = getH2HStats(h2hMap, "Arsenal", "Chelsea");
    expect(s1).not.toBeNull();
    expect(s1!.meetings).toBe(4);
    expect(s1!.homeWinRate).toBeCloseTo(0.75, 5);
    expect(s1!.drawRate).toBeCloseTo(0.25, 5);
    // Reversed fixture: chelsea is home → its win rate is 0/4
    const s2 = getH2HStats(h2hMap, "Chelsea", "Arsenal");
    expect(s2!.homeWinRate).toBe(0);
    // Fewer than 2 meetings → null (prior fallback)
    const sparse: any = { "arsenalchelsea": { meetings: 1, draws: 0, winsFirst: 1, winsSecond: 0 } };
    expect(getH2HStats(sparse, "Arsenal", "Chelsea")).toBeNull();
  });
});

describe("market-1x2 draw base — real H2H draw rate", () => {
  const BASE_FEATURES = {
    eloDiff: 50,
    homePPG: 1.8, awayPPG: 1.2,
    homeGF: 1.6, homeGA: 0.9, awayGF: 0.9, awayGA: 1.4,
    cleanSheet: 0.35, homeWinRate: 0.55, awayWinRate: 0.3,
    streak: 1, fatigue: 0, h2h: 0.5,
  };

  test("high H2H draw rate raises draw prob vs flat 0.25 base", () => {
    const base = m1x2.predict({ ...BASE_FEATURES }, null);
    const drawish = m1x2.predict(
      { ...BASE_FEATURES, h2hDrawRate: 0.5, h2hMeetings: 10 },
      null
    );
    expect(drawish.draw).toBeGreaterThan(base.draw);
  });

  test("low H2H draw rate lowers draw prob", () => {
    const base = m1x2.predict({ ...BASE_FEATURES }, null);
    const noDraw = m1x2.predict(
      { ...BASE_FEATURES, h2hDrawRate: 0.05, h2hMeetings: 12 },
      null
    );
    expect(noDraw.draw).toBeLessThan(base.draw);
  });

  test("fewer than 2 meetings → flat 0.25 prior (no overfit)", () => {
    const base = m1x2.predict({ ...BASE_FEATURES }, null);
    const oneMeeting = m1x2.predict(
      { ...BASE_FEATURES, h2hDrawRate: 0.9, h2hMeetings: 1 },
      null
    );
    expect(oneMeeting.draw).toBeCloseTo(base.draw, 6);
  });
});
