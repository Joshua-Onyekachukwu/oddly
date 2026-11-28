import {
  aug1OnOrBefore,
  classifyMotivation,
  computeLeagueMotivation,
  defaultRelegationZoneSize,
  deriveSeasonWindows,
  seasonLabelForStart,
  seasonProgress,
  MotivationContext,
} from "./motivation";
import { StandingRow } from "./standings";

function ctx(overrides: Partial<MotivationContext> = {}): MotivationContext {
  return {
    leaderPoints: 60,
    relegationLinePoints: 30,
    europeanLinePoints: 48,
    seasonProgress: 0.5,
    ...overrides,
  };
}

describe("defaultRelegationZoneSize", () => {
  it("uses explicit sizes for common league sizes", () => {
    expect(defaultRelegationZoneSize(20)).toBe(3);
    expect(defaultRelegationZoneSize(18)).toBe(4);
    expect(defaultRelegationZoneSize(16)).toBe(2);
  });

  it("falls back to ~15% rounded, min 2", () => {
    expect(defaultRelegationZoneSize(10)).toBe(2);
    expect(defaultRelegationZoneSize(14)).toBe(2);
    expect(defaultRelegationZoneSize(24)).toBe(4);
  });
});

describe("deriveSeasonWindows", () => {
  it("returns empty for no valid kickoffs", () => {
    expect(deriveSeasonWindows([])).toEqual([]);
    expect(deriveSeasonWindows([null, "not-a-date"])).toEqual([]);
  });

  it("splits seasons on gaps larger than 60 days", () => {
    // Monthly-ish spacing keeps every in-season gap < 60d (real leagues
    // play ~weekly; longest breaks ~7 weeks for World Cups).
    const windows = deriveSeasonWindows([
      "2025-08-16T12:00:00Z",
      "2025-09-16T12:00:00Z",
      "2025-10-16T12:00:00Z",
      "2025-11-16T12:00:00Z",
      "2025-12-16T12:00:00Z",
      "2026-01-16T12:00:00Z",
      "2026-02-16T12:00:00Z",
      "2026-03-16T12:00:00Z",
      "2026-04-16T12:00:00Z",
      "2026-05-16T12:00:00Z",
      "2026-08-10T12:00:00Z", // >60d gap → new season
      "2026-08-11T12:00:00Z",
    ]);
    expect(windows).toHaveLength(2);
    expect(windows[0].fixtureCount).toBe(10);
    expect(windows[1].fixtureCount).toBe(2);
    expect(windows[1].start).toBe("2026-08-10T12:00:00.000Z");
  });

  it("sorts unordered input", () => {
    const windows = deriveSeasonWindows([
      "2026-08-11T12:00:00Z",
      "2025-08-16T12:00:00Z",
    ]);
    expect(windows).toHaveLength(2);
    expect(windows[0].start).toContain("2025-08-16");
  });
});

describe("seasonLabelForStart / aug1OnOrBefore / seasonProgress", () => {
  it("labels an Aug-start season YYYY-YY", () => {
    expect(seasonLabelForStart("2026-08-01T00:00:00Z")).toBe("2026-27");
    expect(seasonLabelForStart("2025-08-10T12:00:00Z")).toBe("2025-26");
  });

  it("labels a July-start season by the upcoming August", () => {
    // Belgian Pro League style: season opens late July.
    expect(seasonLabelForStart("2025-07-23T12:00:00Z")).toBe("2025-26");
  });

  it("aug1OnOrBefore handles months before August", () => {
    expect(aug1OnOrBefore("2026-11-28T00:00:00Z")).toBe("2026-08-01T00:00:00.000Z");
    expect(aug1OnOrBefore("2026-03-01T00:00:00Z")).toBe("2025-08-01T00:00:00.000Z");
  });

  it("seasonProgress is clamped 0..1", () => {
    expect(seasonProgress("2026-11-28T00:00:00Z", "2026-08-01T00:00:00Z")).toBeCloseTo(119 / 300, 3);
    expect(seasonProgress("2030-01-01T00:00:00Z", "2026-08-01T00:00:00Z")).toBe(1);
    expect(seasonProgress("2020-01-01T00:00:00Z", "2026-08-01T00:00:00Z")).toBe(0);
  });
});

describe("classifyMotivation", () => {
  const base = { gamesPlayed: 30, teamCount: 20 };

  it("classifies a team inside the relegation zone", () => {
    // 20 teams, zone=3 → positions 18-20 relegated. Team at pos 19, 28 pts
    // vs safety line 30 → gapToRelegation = -2.
    const r = classifyMotivation(
      { position: 19, points: 28, gamesPlayed: 30 },
      20,
      ctx({ relegationLinePoints: 30, leaderPoints: 60, seasonProgress: 0.8 })
    );
    expect(r.motivationClass).toBe("relegation_battle");
    expect(r.gapToRelegation).toBe(-2);
    expect(r.mustWin).toBe(true); // progress >= 0.6 and relegation battle
  });

  it("classifies a team just above the zone but within gap threshold", () => {
    // pos 15 (safe position boundary is 17 for zone 3), points 33 vs line 30
    // → gap 3 <= late limit 5 → relegation_battle even though outside zone.
    const r = classifyMotivation(
      { position: 15, points: 33, gamesPlayed: 30 },
      20,
      ctx({ relegationLinePoints: 30, leaderPoints: 60, europeanLinePoints: 48, seasonProgress: 0.8 })
    );
    expect(r.motivationClass).toBe("relegation_battle");
  });

  it("zone size differs per league size (18-team → bottom 4)", () => {
    // 18 teams, zone=4 → positions 15-18 relegated. pos 16 → battle.
    const r = classifyMotivation(
      { position: 16, points: 25, gamesPlayed: 30 },
      18,
      ctx({ relegationLinePoints: 30, leaderPoints: 55, seasonProgress: 0.5 })
    );
    expect(r.motivationClass).toBe("relegation_battle");
    expect(r.teamCount).toBe(18);
  });

  it("classifies title race by gap to leader", () => {
    const r = classifyMotivation(
      { position: 2, points: 52, gamesPlayed: 30 },
      20,
      ctx({ leaderPoints: 60, relegationLinePoints: 30, europeanLinePoints: 48, seasonProgress: 0.5 })
    );
    expect(r.motivationClass).toBe("title_race");
    expect(r.gapToLeader).toBe(8);
  });

  it("title race threshold tightens late in the season", () => {
    // gap 10: within early limit (12) but not late limit (7).
    const early = classifyMotivation(
      { position: 3, points: 50, gamesPlayed: 20 },
      20,
      ctx({ leaderPoints: 60, relegationLinePoints: 25, europeanLinePoints: 45, seasonProgress: 0.4 })
    );
    const late = classifyMotivation(
      { position: 3, points: 50, gamesPlayed: 34 },
      20,
      ctx({ leaderPoints: 60, relegationLinePoints: 25, europeanLinePoints: 45, seasonProgress: 0.85 })
    );
    expect(early.motivationClass).toBe("title_race");
    expect(late.motivationClass).not.toBe("title_race");
  });

  it("classifies European spots for teams inside the places", () => {
    const r = classifyMotivation(
      { position: 4, points: 50, gamesPlayed: 30 },
      20,
      // leader far enough away that title_race doesn't claim it first
      ctx({ leaderPoints: 65, relegationLinePoints: 30, europeanLinePoints: 48, seasonProgress: 0.5 })
    );
    expect(r.motivationClass).toBe("european_spots");
    expect(r.gapToEurope).toBe(2);
  });

  it("nothing_to_play_for requires late season AND safe margins", () => {
    const safe = { position: 10, points: 45, gamesPlayed: 34 };
    const early = classifyMotivation(safe, 20, ctx({ seasonProgress: 0.5 }));
    const late = classifyMotivation(
      safe,
      20,
      ctx({ leaderPoints: 65, relegationLinePoints: 30, europeanLinePoints: 50, seasonProgress: 0.9 })
    );
    expect(early.motivationClass).toBe("mid_table"); // same margins, not late
    expect(late.motivationClass).toBe("nothing_to_play_for");
  });

  it("mid_table when no boundary is in reach", () => {
    const r = classifyMotivation(
      { position: 10, points: 42, gamesPlayed: 30 },
      20,
      ctx({ leaderPoints: 60, relegationLinePoints: 28, europeanLinePoints: 50, seasonProgress: 0.5 })
    );
    expect(r.motivationClass).toBe("mid_table");
    expect(r.mustWin).toBe(false);
  });

  it("must_win is false early in the season even for relegation battles", () => {
    const r = classifyMotivation(
      { position: 19, points: 20, gamesPlayed: 10 },
      20,
      ctx({ leaderPoints: 40, relegationLinePoints: 30, seasonProgress: 0.3 })
    );
    expect(r.motivationClass).toBe("relegation_battle");
    expect(r.mustWin).toBe(false);
  });

  it("scores are bounded 0..1 and contested classes score above mid_table", () => {
    const title = classifyMotivation(
      { position: 1, points: 60, gamesPlayed: 30 },
      20,
      ctx({ leaderPoints: 60 })
    );
    const mid = classifyMotivation(
      { position: 10, points: 40, gamesPlayed: 30 },
      20,
      ctx({ leaderPoints: 60, relegationLinePoints: 28, europeanLinePoints: 52 })
    );
    expect(title.motivationScore).toBeGreaterThan(mid.motivationScore);
    expect(title.motivationScore).toBeLessThanOrEqual(1);
    expect(mid.motivationScore).toBeGreaterThanOrEqual(0);
  });

  it("computes pointsPerGame and requiredPaceToSafety", () => {
    const r = classifyMotivation(
      { position: 18, points: 30, gamesPlayed: 30 },
      20,
      ctx({
        leaderPoints: 55,
        relegationLinePoints: 34,
        expectedSeasonGames: 38,
        seasonProgress: 0.8,
      })
    );
    expect(r.pointsPerGame).toBe(1);
    // needs 35-30=5 pts over 8 remaining games → 0.625 ppg
    expect(r.requiredPaceToSafety).toBeCloseTo(0.625, 3);
  });
});

describe("computeLeagueMotivation", () => {
  function row(teamId: string, points: number, played = 30): StandingRow {
    return {
      teamKey: `id:${teamId}`,
      teamId,
      teamName: teamId,
      played,
      won: 10,
      drawn: 0,
      lost: 0,
      goalsFor: 30,
      goalsAgainst: 20,
      goalDiff: 10,
      points,
      form: [],
    };
  }

  it("derives leader/line points from the table and assigns positions", () => {
    // 20 teams: leader 70, bottom team 20. Relegation line = pos 17.
    const rows: StandingRow[] = [];
    for (let i = 0; i < 20; i++) {
      // descending points 70 → 20
      rows.push(row(`t${i}`, 70 - i * 2.5 > 20 ? 70 - i * 2.5 : 20, 34));
    }
    // Force exact ordering: give explicit points.
    rows.length = 0;
    for (let i = 0; i < 20; i++) rows.push(row(`t${i}`, 70 - i * 2, 34));
    const out = computeLeagueMotivation(rows, { seasonProgress: 0.85, europeanSpots: 5 });
    expect(out).toHaveLength(20);
    expect(out[0].position).toBe(1);
    expect(out[0].gapToLeader).toBe(0);
    expect(out[0].motivationClass).toBe("title_race");
    const last = out[19];
    expect(last.position).toBe(20);
    expect(last.gapToRelegation).toBeLessThan(0); // inside zone
    expect(last.motivationClass).toBe("relegation_battle");
    // Every row carries teamId through.
    expect(out.every((a) => a.teamId && a.teamId.startsWith("t"))).toBe(true);
  });

  it("returns empty for tiny tables", () => {
    expect(computeLeagueMotivation([row("a", 10)], { seasonProgress: 0.5 })).toEqual([]);
  });
});
