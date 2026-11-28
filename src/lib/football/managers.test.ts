import {
  seasonWindowForLeague,
  normalizeManagerName,
  detectNewManager,
  gamesSinceDate,
} from "./managers";

describe("seasonWindowForLeague", () => {
  it("uses Jul–Jun windows for European leagues", () => {
    expect(seasonWindowForLeague(2024, "Premier League")).toEqual({
      start: "2024-07-01",
      endExclusive: "2025-07-01",
    });
  });

  it("uses calendar-year windows for Brazil/MLS", () => {
    expect(seasonWindowForLeague(2024, "Brasileirão")).toEqual({
      start: "2024-01-01",
      endExclusive: "2025-01-01",
    });
    expect(seasonWindowForLeague(2024, "MLS").start).toBe("2024-01-01");
  });

  it("defaults to European window without a league name", () => {
    expect(seasonWindowForLeague(2023).start).toBe("2023-07-01");
  });
});

describe("normalizeManagerName", () => {
  it("lowercases, strips accents, collapses whitespace", () => {
    expect(normalizeManagerName("  Jürgen  Klopp ")).toBe("jurgen klopp");
    expect(normalizeManagerName("Pep LÓPEZ")).toBe("pep lopez");
    expect(normalizeManagerName(null)).toBe("");
  });
});

describe("detectNewManager", () => {
  it("flags a changed coach", () => {
    expect(detectNewManager("Andoni Iraola", "Marco Silva")).toBe(true);
  });

  it("does not flag the same coach across seasons", () => {
    expect(detectNewManager("Mikel Arteta", "Mikel Arteta")).toBe(false);
    expect(detectNewManager("mikel arteta", "Mikel  Arteta")).toBe(false);
  });

  it("does not flag when prior season is unknown", () => {
    expect(detectNewManager("Some Manager", null)).toBe(false);
    expect(detectNewManager(null, "Some Manager")).toBe(false);
  });
});

describe("gamesSinceDate", () => {
  const dates = [
    "2024-08-10T15:00:00Z",
    "2024-08-17T15:00:00Z",
    "2024-08-24T15:00:00Z",
    null,
    "not-a-date",
  ];

  it("counts fixtures on/after the season start", () => {
    expect(gamesSinceDate(dates, "2024-08-01")).toBe(3);
    expect(gamesSinceDate(dates, "2024-08-17")).toBe(2);
    expect(gamesSinceDate(dates, "2025-01-01")).toBe(0);
  });

  it("handles Date objects and invalid input", () => {
    expect(gamesSinceDate([new Date("2024-09-01T00:00:00Z")], "2024-08-01")).toBe(1);
    expect(gamesSinceDate(dates, "bogus")).toBe(0);
    expect(gamesSinceDate([], "2024-08-01")).toBe(0);
  });
});
