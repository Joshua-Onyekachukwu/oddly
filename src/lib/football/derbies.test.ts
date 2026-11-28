import { isDerbyFixture, DERBY_PAIRS } from "./derbies";
import { normalizeTeamName } from "./team-normalizer";

describe("isDerbyFixture", () => {
  it("flags famous derbies regardless of home/away order", () => {
    expect(isDerbyFixture("Arsenal", "Tottenham")).toBe(true);
    expect(isDerbyFixture("Tottenham Hotspur", "Arsenal FC")).toBe(true);
    expect(isDerbyFixture("Real Madrid", "Barcelona")).toBe(true);
    expect(isDerbyFixture("FC Barcelona", "Real Madrid CF")).toBe(true);
    expect(isDerbyFixture("Celtic", "Rangers")).toBe(true);
    expect(isDerbyFixture("Galatasaray", "Fenerbahce")).toBe(true);
  });

  it("handles DB canonical-name variants", () => {
    expect(isDerbyFixture("Man United", "Liverpool")).toBe(true);
    expect(isDerbyFixture("Bayern Munich", "Borussia Dortmund")).toBe(true);
    expect(isDerbyFixture("Sheffield United", "Sheffield Weds")).toBe(true);
    expect(isDerbyFixture("Paris Saint-Germain", "Olympique Marseille")).toBe(true);
    expect(isDerbyFixture("Porto", "Benfica")).toBe(true);
    expect(isDerbyFixture("Sporting Lisbon", "FC Porto")).toBe(true);
    expect(isDerbyFixture("Flamengo", "Fluminense")).toBe(true);
    expect(isDerbyFixture("Inter Milan", "AC Milan")).toBe(true);
    expect(isDerbyFixture("AS Roma", "Lazio")).toBe(true);
    expect(isDerbyFixture("Ajax", "PSV Eindhoven")).toBe(true);
  });

  it("returns false for non-derby fixtures", () => {
    expect(isDerbyFixture("Arsenal", "Liverpool")).toBe(false);
    expect(isDerbyFixture("Real Madrid", "Sevilla")).toBe(false);
    expect(isDerbyFixture("Bayern Munich", "RB Leipzig")).toBe(false);
  });

  it("returns false for missing/empty/same-team inputs", () => {
    expect(isDerbyFixture(null, "Arsenal")).toBe(false);
    expect(isDerbyFixture("", "Tottenham")).toBe(false);
    expect(isDerbyFixture("Arsenal", "Arsenal")).toBe(false);
    expect(isDerbyFixture("Unknown Team", "Another Unknown")).toBe(false);
  });
});

describe("DERBY_PAIRS integrity", () => {
  it("all pair keys are normalized-name form", () => {
    for (const [a, b] of DERBY_PAIRS) {
      expect(normalizeTeamName(a)).toBe(a);
      expect(normalizeTeamName(b)).toBe(b);
      expect(a < b || b < a).toBe(true);
      expect(a).not.toBe(b);
    }
  });

  it("has no duplicate pairs", () => {
    const keys = DERBY_PAIRS.map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
