import {
  computeFixtureCongestion,
  computeTeamCongestion,
  isEuropeanLeagueName,
  CongestionTeamContext,
} from "./congestion";

const KO = "2026-11-28T15:00:00.000Z"; // Saturday-ish kickoff

function team(matches: { kickoffTime: string; leagueName?: string }[], dailyMinutes?: Record<string, number>): CongestionTeamContext {
  return { teamId: "t1", matches, dailyMinutes };
}

describe("isEuropeanLeagueName", () => {
  it("matches UEFA club competitions", () => {
    expect(isEuropeanLeagueName("Champions League")).toBe(true);
    expect(isEuropeanLeagueName("UEFA Europa League")).toBe(true);
    expect(isEuropeanLeagueName("UEFA Conference League")).toBe(true);
    expect(isEuropeanLeagueName("Premier League")).toBe(false);
    expect(isEuropeanLeagueName(null)).toBe(false);
  });
});

describe("computeTeamCongestion", () => {
  it("counts matches in the 14 days before kickoff only", () => {
    const t = team([
      { kickoffTime: "2026-11-20T15:00:00.000Z" }, // 8d before → counts
      { kickoffTime: "2026-11-14T15:00:00.000Z" }, // exactly 14d → counts
      { kickoffTime: "2026-11-13T15:00:00.000Z" }, // 15d before → excluded
      { kickoffTime: "2026-11-29T15:00:00.000Z" }, // after → not in before
    ]);
    const r = computeTeamCongestion(t, KO, true);
    expect(r.matches14dBefore).toBe(2);
    expect(r.matches14dAfter).toBe(1);
  });

  it("computes turnaround days from the most recent prior match", () => {
    const t = team([
      { kickoffTime: "2026-11-25T15:00:00.000Z" }, // 3d before
      { kickoffTime: "2026-11-10T15:00:00.000Z" }, // older
    ]);
    const r = computeTeamCongestion(t, KO, true);
    expect(r.turnaroundDays).toBe(3);
  });

  it("returns null turnaround when no prior match", () => {
    const r = computeTeamCongestion(team([{ kickoffTime: "2026-12-01T15:00:00.000Z" }]), KO, true);
    expect(r.turnaroundDays).toBeNull();
    expect(r.matches14dBefore).toBe(0);
  });

  it("flags midweek European fixture within 4 days before a domestic fixture", () => {
    const t = team([
      { kickoffTime: "2026-11-25T20:00:00.000Z", leagueName: "Champions League" }, // 3d before
    ]);
    const r = computeTeamCongestion(t, KO, true);
    expect(r.midweekEuropean).toBe(true);
  });

  it("does not flag European fixtures older than 4 days", () => {
    const t = team([
      { kickoffTime: "2026-11-23T20:00:00.000Z", leagueName: "Champions League" }, // 5d before
    ]);
    const r = computeTeamCongestion(t, KO, true);
    expect(r.midweekEuropean).toBe(false);
  });

  it("does not flag when the assessed fixture is itself European", () => {
    const t = team([
      { kickoffTime: "2026-11-25T20:00:00.000Z", leagueName: "Champions League" },
    ]);
    const r = computeTeamCongestion(t, KO, false);
    expect(r.midweekEuropean).toBe(false);
  });

  it("sums minutes played in the 14-day window", () => {
    const t = team(
      [{ kickoffTime: "2026-11-20T15:00:00.000Z" }],
      {
        "2026-11-20": 90,
        "2026-11-21": 45,
        "2026-11-10": 90, // outside 14d window (18d before)
        "2026-11-28": 90, // on kickoff day — excluded (window is [ko-14d, ko))
      }
    );
    const r = computeTeamCongestion(t, KO, true);
    expect(r.minutes14d).toBe(135);
  });

  it("handles unparseable kickoff gracefully", () => {
    const r = computeTeamCongestion(team([]), "not-a-date", true);
    expect(r.matches14dBefore).toBe(0);
    expect(r.turnaroundDays).toBeNull();
  });
});

describe("computeFixtureCongestion", () => {
  it("produces the flat fixture_congestion row shape", () => {
    const row = computeFixtureCongestion({
      fixtureId: "f1",
      kickoffTime: KO,
      leagueName: "Premier League",
      homeTeamId: "h",
      awayTeamId: "a",
      home: {
        teamId: "h",
        matches: [{ kickoffTime: "2026-11-21T15:00:00.000Z", leagueName: "Premier League" }],
        dailyMinutes: { "2026-11-21": 90 },
      },
      away: {
        teamId: "a",
        matches: [{ kickoffTime: "2026-11-26T17:45:00.000Z", leagueName: "Champions League" }],
        dailyMinutes: null,
      },
    });
    expect(row.fixture_id).toBe("f1");
    expect(row.home_matches_14d).toBe(1);
    expect(row.away_matches_14d).toBe(1);
    expect(row.home_turnaround_days).toBe(7);
    expect(row.away_turnaround_days).toBe(1); // Nov 26 17:45 → Nov 28 15:00 = 1.88d → floor 1
    expect(row.home_midweek_european).toBe(false);
    expect(row.away_midweek_european).toBe(true); // UCL 2d before domestic fixture
    expect(row.home_minutes_14d).toBe(90);
    expect(row.away_minutes_14d).toBe(0);
  });
});
