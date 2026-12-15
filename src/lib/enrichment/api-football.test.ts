// The module under test instantiates a Supabase admin client at import
// time; stub it — these tests only exercise pure helpers.
jest.mock("@supabase/supabase-js", () => ({
  createClient: jest.fn(() => ({})),
}));

import {
  utcDay,
  mapApiInjuryStatus,
  normalizeLineup,
  buildLineupTargets,
  leagueIdsInFixtures,
  matchDbFixtures,
} from "./api-football";
import type {
  ApiFootballInjuryItem,
  ApiFootballLineup,
  FootballFixture,
} from "@/lib/api/football";

// ── Fixtures ─────────────────────────────────────────────────────────

function makeFixture(overrides: {
  id?: number;
  leagueId?: number;
  timestamp?: number; // seconds
  status?: string;
}): FootballFixture {
  const ts = overrides.timestamp ?? Math.floor(Date.now() / 1000) + 3600;
  return {
    id: overrides.id ?? 1,
    league: {
      id: overrides.leagueId ?? 39,
      name: "Premier League",
      country: "England",
      logo: "",
      flag: "",
      season: 2025,
    },
    teams: {
      home: { id: 1, name: "Home", logo: "", winner: null },
      away: { id: 2, name: "Away", logo: "", winner: null },
    },
    goals: { home: null, away: null },
    score: {
      halftime: { home: null, away: null },
      fulltime: { home: null, away: null },
    },
    fixture: {
      id: overrides.id ?? 1,
      date: new Date(ts * 1000).toISOString(),
      timestamp: ts,
      status: { short: overrides.status ?? "NS", long: "Not Started", elapsed: null },
    },
  };
}

function makeInjury(overrides: {
  type?: string | null;
  reason?: string | null;
}): ApiFootballInjuryItem {
  return {
    player: {
      id: 10,
      name: "Test Player",
      type: overrides.type ?? null,
      reason: overrides.reason ?? null,
    },
    team: { id: 33, name: "Test FC" },
    fixture: { id: 1, date: "2025-01-01T15:00:00+00:00" },
    league: { id: 39, name: "Premier League", season: 2025 },
  };
}

// ── utcDay ───────────────────────────────────────────────────────────

describe("utcDay", () => {
  it("returns YYYY-MM-DD in UTC", () => {
    expect(utcDay(new Date("2025-06-15T23:59:59Z"))).toBe("2025-06-15");
    expect(utcDay(new Date("2025-06-16T00:00:01Z"))).toBe("2025-06-16");
  });
});

// ── mapApiInjuryStatus ───────────────────────────────────────────────

describe("mapApiInjuryStatus", () => {
  it("maps suspensions to suspended", () => {
    expect(
      mapApiInjuryStatus(makeInjury({ type: "Missing Fixture", reason: "Suspended" }))
    ).toBe("suspended");
    expect(
      mapApiInjuryStatus(makeInjury({ type: "Suspended", reason: null }))
    ).toBe("suspended");
  });

  it("maps red/yellow card reasons to suspended", () => {
    expect(
      mapApiInjuryStatus(makeInjury({ type: "Missing Fixture", reason: "Red Card" }))
    ).toBe("suspended");
  });

  it("maps doubtful/questionable to doubtful", () => {
    expect(
      mapApiInjuryStatus(makeInjury({ type: "Questionable", reason: "Knock" }))
    ).toBe("doubtful");
    expect(
      mapApiInjuryStatus(makeInjury({ type: null, reason: "Late fitness test" }))
    ).toBe("doubtful");
  });

  it("maps injuries and missing fixtures to injured", () => {
    expect(
      mapApiInjuryStatus(makeInjury({ type: "Missing Fixture", reason: "Knee Injury" }))
    ).toBe("injured");
    expect(
      mapApiInjuryStatus(makeInjury({ type: null, reason: "Hamstring strain" }))
    ).toBe("injured");
  });

  it("defaults to injured for unrecognized records", () => {
    expect(mapApiInjuryStatus(makeInjury({ type: null, reason: null }))).toBe("injured");
  });
});

// ── normalizeLineup ──────────────────────────────────────────────────

describe("normalizeLineup", () => {
  it("flattens startXI and substitutes into StoredLineup", () => {
    const lineup: ApiFootballLineup = {
      team: { id: 1, name: "Home" },
      formation: "4-3-3",
      startXI: [
        {
          player: { id: 101, name: "Keeper" },
          pos: "G",
          grid: "1:1",
          number: 1,
        },
        {
          player: { id: 102, name: "Striker" },
          pos: "F",
          grid: "4:3",
          number: 9,
        },
      ],
      substitutes: [
        { player: { id: 103, name: "Sub" }, pos: "M", grid: null, number: 20 },
      ],
    };

    const out = normalizeLineup(lineup);
    expect(out.formation).toBe("4-3-3");
    expect(out.start_xi).toHaveLength(2);
    expect(out.start_xi[0]).toEqual({
      player_id: 101,
      name: "Keeper",
      number: 1,
      pos: "G",
      grid: "1:1",
    });
    expect(out.substitutes).toHaveLength(1);
    expect(out.substitutes[0].player_id).toBe(103);
  });

  it("handles missing arrays and null fields", () => {
    const out = normalizeLineup({
      team: { id: 1, name: "X" },
      formation: null,
      startXI: [],
      substitutes: [],
    });
    expect(out.formation).toBeNull();
    expect(out.start_xi).toEqual([]);
    expect(out.substitutes).toEqual([]);
  });
});

// ── buildLineupTargets ───────────────────────────────────────────────

describe("buildLineupTargets", () => {
  const now = new Date("2025-06-15T12:00:00Z");
  const inWindow = Math.floor(now.getTime() / 1000) + 30 * 60; // +30min
  const inWindowFar = Math.floor(now.getTime() / 1000) + 90 * 60; // +90min
  const outsideWindow = Math.floor(now.getTime() / 1000) + 3 * 3600; // +3h
  const past = Math.floor(now.getTime() / 1000) - 600;

  it("selects only not-started fixtures inside the window, closest first", () => {
    const fixtures = [
      makeFixture({ id: 1, timestamp: outsideWindow }),
      makeFixture({ id: 2, timestamp: past }),
      makeFixture({ id: 3, timestamp: inWindowFar }),
      makeFixture({ id: 4, timestamp: inWindow }),
      makeFixture({ id: 5, timestamp: inWindow, status: "1H" }), // live — excluded
      makeFixture({ id: 6, timestamp: inWindow, status: "FT" }), // finished — excluded
    ];

    const targets = buildLineupTargets(fixtures, now, 100);
    expect(targets.map((f) => f.id)).toEqual([4, 3]);
  });

  it("respects a custom window", () => {
    const fixtures = [
      makeFixture({ id: 1, timestamp: inWindow }),
      makeFixture({ id: 2, timestamp: inWindowFar }),
    ];
    const targets = buildLineupTargets(fixtures, now, 45);
    expect(targets.map((f) => f.id)).toEqual([1]);
  });
});

// ── leagueIdsInFixtures ──────────────────────────────────────────────

describe("leagueIdsInFixtures", () => {
  it("returns deduped league ids", () => {
    const fixtures = [
      makeFixture({ id: 1, leagueId: 39 }),
      makeFixture({ id: 2, leagueId: 39 }),
      makeFixture({ id: 3, leagueId: 140 }),
    ];
    expect(leagueIdsInFixtures(fixtures).sort((a, b) => a - b)).toEqual([39, 140]);
  });
});

// ── matchDbFixtures ──────────────────────────────────────────────────

describe("matchDbFixtures", () => {
  const apiFixture = makeFixture({ id: 555, leagueId: 39 });
  const apiTs = apiFixture.fixture.timestamp * 1000;

  it("matches by provider + external_id first", () => {
    const db = [
      {
        id: "db-1",
        league_id: "league-x",
        kickoff_time: new Date(apiTs + 30 * 60 * 1000).toISOString(), // far off
        external_id: "555",
        provider: "api-football",
      },
    ];
    const map = matchDbFixtures([apiFixture], db, new Map());
    expect(map.get(555)).toBe("db-1");
  });

  it("matches same-league kickoff within tolerance", () => {
    const db = [
      {
        id: "db-2",
        league_id: "league-39",
        kickoff_time: new Date(apiTs + 10 * 60 * 1000).toISOString(),
        external_id: "odds-evt-1",
        provider: "the-odds-api",
      },
    ];
    const map = matchDbFixtures([apiFixture], db, new Map([[39, "league-39"]]));
    expect(map.get(555)).toBe("db-2");
  });

  it("does not match outside tolerance or wrong league", () => {
    const db = [
      {
        id: "db-3",
        league_id: "league-39",
        kickoff_time: new Date(apiTs + 60 * 60 * 1000).toISOString(), // 60min > 20min tol
        external_id: null,
        provider: "the-odds-api",
      },
      {
        id: "db-4",
        league_id: "league-other",
        kickoff_time: new Date(apiTs).toISOString(),
        external_id: null,
        provider: "the-odds-api",
      },
    ];
    const map = matchDbFixtures([apiFixture], db, new Map([[39, "league-39"]]));
    expect(map.has(555)).toBe(false);
  });
});
