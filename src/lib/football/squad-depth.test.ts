import {
  computeSquadDepth,
  rankSquadPlayers,
  SquadPlayerInput,
} from "./squad-depth";

function p(key: string, importance01: number, recentStarts = 0): SquadPlayerInput {
  return { playerKey: key, displayName: key, importance01, recentStarts };
}

describe("rankSquadPlayers", () => {
  it("sorts by recent starts desc, then importance desc", () => {
    const ranked = rankSquadPlayers([
      p("a", 0.9, 0),
      p("b", 0.5, 10),
      p("c", 0.8, 10), // same starts as b, higher importance first
      p("d", 0.7, 5),
    ]);
    expect(ranked.map((x) => x.playerKey)).toEqual(["c", "b", "d", "a"]);
  });
});

describe("computeSquadDepth", () => {
  it("sums top-11 importance and bench (ranks 12-18) by starts ranking", () => {
    // 20 players, importance = 0.05 * index, starts = index (so ranking
    // follows starts: p0..p19, p19 has most starts).
    const players: SquadPlayerInput[] = [];
    for (let i = 0; i < 20; i++) {
      players.push(p(`p${i}`, 0.05 * (i + 1), i));
    }
    const r = computeSquadDepth(players);
    expect(r.squadSize).toBe(20);
    // Top 11 by starts = p19..p9 → importance 1.0,0.95,...,0.5 → sum 8.25
    const top11Expected = [20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10]
      .reduce((s, i) => s + 0.05 * i, 0);
    expect(r.top11Importance).toBeCloseTo(top11Expected, 3);
    // Bench ranks 12-18 = p8..p2 → 0.45..0.15 sum 2.1
    const benchExpected = [9, 8, 7, 6, 5, 4, 3].reduce((s, i) => s + 0.05 * i, 0);
    expect(r.benchImportance).toBeCloseTo(benchExpected, 3);
    expect(r.depthRatio).toBeCloseTo(benchExpected / top11Expected, 3);
  });

  it("falls back to importance order when no starts data exists", () => {
    const players = [p("low", 0.2), p("high", 0.9), p("mid", 0.5)];
    const r = computeSquadDepth(players);
    expect(r.top11Importance).toBeCloseTo(1.6, 3); // all 3 in top-11
    expect(r.benchImportance).toBe(0);
    expect(r.depthRatio).toBe(0);
  });

  it("dedupes players by key keeping max importance", () => {
    const r = computeSquadDepth([
      p("mbappe|k", 0.9, 30),
      p("mbappe|k", 0.7, 30), // duplicate variant
      p("other|o", 0.5, 20),
    ]);
    expect(r.squadSize).toBe(2);
    expect(r.top11Importance).toBeCloseTo(1.4, 3);
  });

  it("computes depthRatio = bench/top11 and null when top11 is 0", () => {
    const r = computeSquadDepth([p("a", 0), p("b", 0)]);
    expect(r.top11Importance).toBe(0);
    expect(r.depthRatio).toBeNull();
  });

  it("weights injury exposure by status severity", () => {
    const players = Array.from({ length: 12 }, (_, i) => p(`p${i}`, 0.1, 20 - i));
    const r = computeSquadDepth(players, [
      { playerKey: "p0", status: "injured" },       // weight 1 * 0.1
      { playerKey: "p1", status: "suspended" },    // weight 1 * 0.1
      { playerKey: "p2", status: "doubtful" },     // weight 0.5 * 0.1
      { playerKey: "ghost", status: "injured", importance01: 0.4 }, // not in squad → fallback 0.4
      { playerKey: "p3", status: "fit" },         // unknown status → default 0.5 * 0.1
    ]);
    // p0..p11 importance all 0.1; p0-p3 keys exist.
    // exposure = 0.1*(1+1+0.5+0.5) + 0.4 = 0.3 + 0.4 = 0.7
    expect(r.injuryExposure).toBeCloseTo(0.7, 3);
  });

  it("handles empty squad", () => {
    const r = computeSquadDepth([], [{ playerKey: "x", status: "injured", importance01: 0.5 }]);
    expect(r.squadSize).toBe(0);
    expect(r.top11Importance).toBe(0);
    expect(r.depthRatio).toBeNull();
    expect(r.injuryExposure).toBeCloseTo(0.5, 3);
  });
});
