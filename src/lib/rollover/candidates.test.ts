/**
 * Tests for oddsKeyVariants — the (prediction market, selection) →
 * odds_snapshots key alias expansion used by fetchRolloverCandidates.
 *
 * Regression coverage: stored totals odds embed the line in the MARKET
 * key ("over_under_0.5" | "over", written by src/lib/sync/odds.ts) while
 * predictions carry it in the selection ("ou" | "over_0.5"). Before the
 * fix no variant bridged the two spellings, so every OU pick resolved
 * no odds.
 */

jest.mock("@supabase/supabase-js", () => ({
  createClient: jest.fn(() => ({ from: jest.fn() })),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";

import { oddsKeyVariants } from "./candidates";

describe("oddsKeyVariants — OU line-in-market stored format", () => {
  test("ou|over_0.5 resolves stored over_under_0.5|over", () => {
    const keys = oddsKeyVariants("ou", "over_0.5");
    expect(keys).toContain("over_under_0.5|over");
    expect(keys).toContain("over_under_0.5|over_0.5");
  });

  test("ou|under_4.5 resolves stored over_under_4.5|under", () => {
    const keys = oddsKeyVariants("ou", "under_4.5");
    expect(keys).toContain("over_under_4.5|under");
  });

  test("over_under market alias gets the same treatment", () => {
    const keys = oddsKeyVariants("over_under", "over_1.5");
    expect(keys).toContain("over_under_1.5|over");
  });

  test("non-line selections are unaffected", () => {
    const keys = oddsKeyVariants("btts", "yes");
    expect(keys).toContain("btts|yes");
    expect(keys.some((k) => k.includes("over_under"))).toBe(false);
  });

  test("homegoals selections keep canonical variants", () => {
    const keys = oddsKeyVariants("HomeGoals", "over_0.5");
    expect(keys).toContain("homegoals|over_0.5");
    expect(keys).toContain("home_goals|over_0.5");
  });
});
