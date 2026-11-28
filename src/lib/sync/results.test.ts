import {
  parseEspnScoreboard,
  matchEventsToFixtures,
  teamMatchScore,
  espnSlugForLeague,
  normalizeLeagueName,
  fetchEspnEvents,
  type ScoreEvent,
  type ResultFixture,
} from "./results";

function fx(partial: Partial<ResultFixture>): ResultFixture {
  return {
    id: partial.id || "fx-1",
    league_id: partial.league_id || "league-1",
    kickoff_time: partial.kickoff_time || "2026-11-21T12:30:00.000Z",
    status: partial.status || "scheduled",
    home_team: partial.home_team ?? { canonical_name: "Manchester City" },
    away_team: partial.away_team ?? { canonical_name: "Fulham" },
  };
}

function ev(partial: Partial<ScoreEvent>): ScoreEvent {
  return {
    source: "espn",
    leagueId: "league-1",
    espnEventId: "e1",
    homeTeam: "Manchester City",
    awayTeam: "Fulham",
    homeScore: 1,
    awayScore: 1,
    kickoffTime: "2026-11-21T12:30:00.000Z",
    outcome: "finished",
    ...partial,
  };
}

describe("normalizeLeagueName", () => {
  it("lowercases, strips accents and punctuation", () => {
    expect(normalizeLeagueName("Brasileirão")).toBe("brasileirao");
    expect(normalizeLeagueName("La Liga")).toBe("la liga");
    expect(normalizeLeagueName("  UEFA   Champions League ")).toBe(
      "uefa champions league"
    );
  });
});

describe("espnSlugForLeague", () => {
  it("prefers the odds-api sport key mapping", () => {
    expect(espnSlugForLeague("Whatever", "soccer_epl")).toBe("eng.1");
    expect(espnSlugForLeague("Whatever", "soccer_uefa_champs_league")).toBe(
      "uefa.champions"
    );
  });
  it("falls back to league name", () => {
    expect(espnSlugForLeague("Premier League", null)).toBe("eng.1");
    expect(espnSlugForLeague("Champions League", null)).toBe("uefa.champions");
    expect(espnSlugForLeague("Serie B", null)).toBeNull();
    expect(espnSlugForLeague(null, null)).toBeNull();
  });
});

describe("teamMatchScore", () => {
  it("scores identical normalized names 1", () => {
    expect(teamMatchScore("Manchester City", "Manchester City")).toBe(1);
    expect(teamMatchScore("Man City", "Manchester City")).toBe(1);
  });
  it("handles verbose vs short forms", () => {
    expect(teamMatchScore("Real Racing Club", "real racing club de santander")).toBeGreaterThanOrEqual(0.6);
    expect(teamMatchScore("Maritimo", "cs maritimo")).toBeGreaterThanOrEqual(0.6);
    // Token-subset: ESPN short name ⊂ verbose canonical name.
    expect(teamMatchScore("Racing Santander", "real racing club de santander")).toBeGreaterThanOrEqual(0.6);
  });
  it("rejects unrelated teams incl. same-city different clubs", () => {
    expect(teamMatchScore("Arsenal", "Chelsea")).toBeLessThan(0.6);
    expect(teamMatchScore("", "Arsenal")).toBe(0);
    // Paris FC ≠ Paris Saint-Germain — must NOT subset-match.
    expect(teamMatchScore("Paris FC", "Paris Saint-Germain")).toBeLessThan(0.6);
    // Borussia Mönchengladbach ≠ Borussia Dortmund.
    expect(teamMatchScore("Borussia Mönchengladbach", "Borussia Dortmund")).toBeLessThan(0.6);
  });
});

describe("parseEspnScoreboard", () => {
  const sample = {
    events: [
      {
        id: "401879233",
        date: "2026-11-21T12:30Z",
        status: {
          type: {
            name: "STATUS_FULL_TIME",
            state: "post",
            completed: true,
            description: "Full Time",
          },
        },
        competitions: [
          {
            competitors: [
              {
                homeAway: "home",
                score: "1",
                team: { displayName: "Manchester City" },
              },
              {
                homeAway: "away",
                score: "1",
                team: { displayName: "Fulham" },
              },
            ],
          },
        ],
      },
      {
        id: "2",
        date: "2026-11-21T15:00Z",
        status: {
          type: { name: "STATUS_SCHEDULED", state: "pre", completed: false },
        },
        competitions: [
          {
            competitors: [
              { homeAway: "home", score: "0", team: { displayName: "Arsenal" } },
              { homeAway: "away", score: "0", team: { displayName: "Chelsea" } },
            ],
          },
        ],
      },
    ],
  };

  it("parses finished events with scores and outcomes", () => {
    const out = parseEspnScoreboard(sample, "league-1");
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      outcome: "finished",
      homeTeam: "Manchester City",
      awayTeam: "Fulham",
      homeScore: 1,
      awayScore: 1,
      kickoffTime: "2026-11-21T12:30:00.000Z",
    });
    expect(out[1].outcome).toBe("scheduled");
  });

  it("handles empty/malformed payloads", () => {
    expect(parseEspnScoreboard({}, "l")).toEqual([]);
    expect(parseEspnScoreboard(null, "l")).toEqual([]);
    expect(parseEspnScoreboard({ events: [{ bogus: true }] }, "l")).toEqual([]);
  });
});

describe("matchEventsToFixtures", () => {
  it("matches a finished event to the right fixture", () => {
    const report = matchEventsToFixtures([ev({})], [fx({})]);
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0].fixture.id).toBe("fx-1");
    expect(report.unmatchedFixtures).toHaveLength(0);
  });

  it("does not match across kickoff window", () => {
    const report = matchEventsToFixtures(
      [ev({ kickoffTime: "2026-11-23T12:30:00.000Z" })],
      [fx({})]
    );
    expect(report.matches).toHaveLength(0);
    expect(report.unmatchedEvents).toHaveLength(1);
    expect(report.unmatchedFixtures).toHaveLength(1);
  });

  it("does not match wrong team names", () => {
    const report = matchEventsToFixtures(
      [ev({ homeTeam: "Arsenal", awayTeam: "Chelsea" })],
      [fx({})]
    );
    expect(report.matches).toHaveLength(0);
  });

  it("skips already-finished fixtures", () => {
    const report = matchEventsToFixtures([ev({})], [fx({ status: "finished" })]);
    expect(report.matches).toHaveLength(0);
    expect(report.unmatchedFixtures).toHaveLength(0);
  });

  it("skips live/scheduled source events", () => {
    const report = matchEventsToFixtures(
      [ev({ outcome: "live", homeScore: null, awayScore: null })],
      [fx({})]
    );
    expect(report.matches).toHaveLength(0);
    expect(report.unmatchedEvents).toHaveLength(1);
  });

  it("flags ambiguous candidates instead of guessing", () => {
    // Same teams, same league, two fixtures within the window.
    const fixtures = [
      fx({ id: "a", kickoff_time: "2026-11-21T12:30:00.000Z" }),
      fx({ id: "b", kickoff_time: "2026-11-21T14:00:00.000Z" }),
    ];
    const report = matchEventsToFixtures([ev({})], fixtures);
    // Both have equal team score; deltas 0 vs 90min — top wins on delta
    // only if separation >30min... 90min > 30min so it accepts the closer one.
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0].fixture.id).toBe("a");

    // Truly ambiguous: identical kickoff times.
    const report2 = matchEventsToFixtures(
      [ev({})],
      [
        fx({ id: "a", kickoff_time: "2026-11-21T12:30:00.000Z" }),
        fx({ id: "b", kickoff_time: "2026-11-21T12:45:00.000Z" }),
      ]
    );
    expect(report2.matches).toHaveLength(0);
    expect(report2.ambiguous).toHaveLength(1);
  });

  it("matches postponed/cancelled outcomes for status updates", () => {
    const report = matchEventsToFixtures(
      [ev({ outcome: "postponed", homeScore: null, awayScore: null })],
      [fx({})]
    );
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0].event.outcome).toBe("postponed");
  });

  it("does not reuse a fixture for two events", () => {
    const report = matchEventsToFixtures(
      [ev({ espnEventId: "e1" }), ev({ espnEventId: "e2", homeScore: 2, awayScore: 0 })],
      [fx({})]
    );
    expect(report.matches).toHaveLength(1);
    expect(report.unmatchedEvents).toHaveLength(1);
  });
});

describe("fetchEspnEvents", () => {
  afterEach(() => jest.restoreAllMocks());

  it("fetches and parses a scoreboard day", async () => {
    const payload = {
      events: [
        {
          id: "9",
          date: "2026-11-21T12:30Z",
          status: { type: { name: "STATUS_FULL_TIME", completed: true, state: "post" } },
          competitions: [
            {
              competitors: [
                { homeAway: "home", score: "2", team: { displayName: "Liverpool" } },
                { homeAway: "away", score: "0", team: { displayName: "Manchester United" } },
              ],
            },
          ],
        },
      ],
    };
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => payload,
    } as any);
    global.fetch = mockFetch as any;

    const out = await fetchEspnEvents("eng.1", "20261121", "league-x");
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining("/soccer/eng.1/scoreboard?dates=20261121"),
      expect.anything()
    );
    expect(out).toHaveLength(1);
    expect(out[0].homeScore).toBe(2);
    expect(out[0].awayScore).toBe(0);
  });

  it("throws on HTTP errors", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 } as any);
    await expect(fetchEspnEvents("eng.1", "20261121", "l")).rejects.toThrow("HTTP 500");
  });
});
