import {
  TICKET_OF_DAY_CONFIG,
  selectDailyTicket,
} from "./ticket-of-day";
import { calibrateProbability } from "../models/calibration";
import { RolloverCandidate } from "../rollover/engine";

// ─── Helpers ───────────────────────────────────────────────────────────

function cand(over: Partial<RolloverCandidate>): RolloverCandidate {
  return {
    fixtureId: "f1",
    fixtureLabel: "Team A vs Team B",
    market: "1x2",
    selection: "home",
    modelProbability: 0.85,
    odds: 1.5,
    leagueId: "league-1",
    ...over,
  };
}

/**
 * Decimal odds whose implied probability sits `margin` BELOW the model
 * prob — passes the market-agreement filter (default tolerance 0.08)
 * while keeping EV positive.
 */
function oddsForProb(p: number, margin = 0.04): number {
  return 1 / (p - margin);
}

// ─── Config ────────────────────────────────────────────────────────────

describe("TICKET_OF_DAY_CONFIG", () => {
  test("is stricter than the default rollover config", () => {
    expect(TICKET_OF_DAY_CONFIG.minLegs).toBe(2);
    expect(TICKET_OF_DAY_CONFIG.maxLegs).toBe(4);
    expect(TICKET_OF_DAY_CONFIG.minCombinedProbability).toBe(0.78);
    expect(TICKET_OF_DAY_CONFIG.minCombinedOdds).toBe(1.8);
    expect(TICKET_OF_DAY_CONFIG.maxCombinedOdds).toBe(2.4);
    expect(TICKET_OF_DAY_CONFIG.excludeSameFixture).toBe(true);
    expect(TICKET_OF_DAY_CONFIG.maxLegsPerLeague).toBe(2);
    expect(TICKET_OF_DAY_CONFIG.correlationDiscountEnabled).toBe(true);
  });

  test("restricts ticket markets to calibrated ones (1x2/dc/dnb)", () => {
    expect(TICKET_OF_DAY_CONFIG.allowedMarkets).toEqual(["1x2", "dc", "dnb"]);
  });

  test("market-agreement tolerance defaults to 0.08 (book margin aware)", () => {
    expect(TICKET_OF_DAY_CONFIG.marketAgreementTolerance).toBe(0.08);
    expect(TICKET_OF_DAY_CONFIG.disableCalibration).toBe(false);
  });
});

// ─── Calibration layer ─────────────────────────────────────────────────

describe("calibrateProbability", () => {
  test("compresses a 0.80 BTTS prob into the ~coin-flip range", () => {
    const cal = calibrateProbability("btts", 0.8, "yes");
    // Measured replay: BTTS yes at p≈0.8 wins ~57–58% — nowhere near 80%.
    expect(cal).toBeGreaterThan(0.53);
    expect(cal).toBeLessThan(0.62);
    expect(cal).toBeLessThan(0.8);
  });

  test("BTTS 'no' and O/U probs compress toward ~0.5", () => {
    expect(calibrateProbability("btts", 0.9, "no")).toBeLessThan(0.55);
    expect(calibrateProbability("ou", 0.9, "over_2.5")).toBeLessThan(0.6);
    expect(calibrateProbability("ou", 0.9, "under")).toBeLessThan(0.58);
  });

  test("1x2 is only mildly adjusted (well calibrated market)", () => {
    // measured ~0.73→75.6%, 0.78→81%
    const cal = calibrateProbability("1x2", 0.75, "home");
    expect(cal).toBeGreaterThan(0.7);
    expect(cal).toBeLessThan(0.82);
  });

  test("dc/dnb derive selection-specific calibrated probs", () => {
    // dc|12 (no draw) raw 0.8 → ~0.84; dnb|home raw 0.6 → ~0.80
    expect(calibrateProbability("dc", 0.8, "12")).toBeGreaterThan(0.8);
    expect(calibrateProbability("dnb", 0.6, "home")).toBeCloseTo(0.8, 1);
    // selection aliases resolve
    expect(calibrateProbability("double_chance", 0.8, "home_away")).toBeCloseTo(
      calibrateProbability("dc", 0.8, "12"),
      6
    );
  });

  test("unknown markets pass through unchanged", () => {
    expect(calibrateProbability("corners", 0.7)).toBeCloseTo(0.7, 6);
  });
});

// ─── Calibration inside the pipeline ───────────────────────────────────

describe("selectDailyTicket — calibration", () => {
  test("calibrated legs carry rawModelProbability for display", () => {
    // dc/dnb ticket under relaxed prob floor; calibration stays ON.
    const legs = [
      cand({ fixtureId: "f1", leagueId: "L1", market: "dc", selection: "12", modelProbability: 0.8 }),
      cand({ fixtureId: "f2", leagueId: "L2", market: "dnb", selection: "home", modelProbability: 0.6 }),
      cand({ fixtureId: "f3", leagueId: "L3", market: "1x2", selection: "home", modelProbability: 0.8 }),
    ];
    // Set odds so implied prob sits just below each CALIBRATED prob.
    for (const l of legs) {
      const cal = calibrateProbability(l.market, l.modelProbability, l.selection);
      l.odds = 1 / (cal - 0.03);
    }

    const result = selectDailyTicket(legs, { minCombinedProbability: 0.5 });

    expect(result.status).toBe("qualified");
    if (result.status !== "qualified") return;
    expect(result.stats.calibrationApplied).toBe(true);
    for (const leg of result.ticket.legs) {
      expect(leg.rawModelProbability).not.toBeNull();
      expect(leg.modelProbability).not.toBeCloseTo(leg.rawModelProbability!);
    }
  });

  test("BTTS/OU markets cannot form tickets even when raw prob is extreme", () => {
    // Even allowing the market through the allow-list, calibrated OU
    // probs (~0.56 max) fail minLegProbability (0.6).
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "L1", market: "ou", selection: "under_2.5", modelProbability: 0.95, odds: 1.05 }),
        cand({ fixtureId: "f2", leagueId: "L2", market: "ou", selection: "over_2.5", modelProbability: 0.95, odds: 1.05 }),
      ],
      { allowedMarkets: ["ou"], minCombinedProbability: 0.5 }
    );
    expect(result.status).toBe("abstained");
    expect(result.stats.calibrationApplied).toBe(true);
  });

  test("ou/btts legs are excluded from tickets by the default allow-list", () => {
    const result = selectDailyTicket([
      cand({ fixtureId: "f1", leagueId: "L1", market: "ou", selection: "over_2.5", modelProbability: 0.95, odds: oddsForProb(0.9) }),
      cand({ fixtureId: "f2", leagueId: "L2", market: "btts", selection: "yes", modelProbability: 0.95, odds: oddsForProb(0.6) }),
    ]);
    expect(result.status).toBe("abstained");
  });
});

// ─── Market-agreement filter ───────────────────────────────────────────

describe("selectDailyTicket — market agreement", () => {
  test("a leg whose model prob disagrees with implied odds is excluded", () => {
    // A and B agree with the market; C claims p≈0.87 calibrated but the
    // bookmaker implies ~0.63 (odds 1.6) — C is dropped, leaving a pool
    // that cannot reach the odds band even relaxed.
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "L1", modelProbability: 0.9, odds: 1.15 }),   // implied .870 vs cal .87
        cand({ fixtureId: "f2", leagueId: "L2", modelProbability: 0.9, odds: 1.15 }),
        cand({ fixtureId: "f3", leagueId: "L3", modelProbability: 0.9, odds: 1.6 }),    // implied .625 → disagreed
      ],
      { disableCalibration: true }
    );

    expect(result.status).toBe("abstained");
    if (result.status !== "abstained") return;
    expect(result.stats.marketAgreementRejected).toBe(1);
    expect(result.marketAgreementRejected).toHaveLength(1);
    expect(result.marketAgreementRejected[0].fixtureId).toBe("f3");
    // The relaxed near-miss run over ALL calibrated legs finds A+C @1.84
    // — it exists only because of the disagreed leg → blame the market.
    expect(result.closestMiss).not.toBeNull();
    expect(result.closestMiss!.gateFailed).toBe("market_disagreement");
  });

  test("abstains with a clear reason when EVERY leg disagrees", () => {
    const result = selectDailyTicket([
      cand({ fixtureId: "f1", leagueId: "L1", modelProbability: 0.9, odds: 3.0 }),
    ]);
    expect(result.status).toBe("abstained");
    if (result.status !== "abstained") return;
    expect(result.reason).toContain("market-agreement");
    expect(result.closestMiss).toBeNull();
    expect(result.marketAgreementRejected).toHaveLength(1);
  });

  test("agreement tolerance is configurable", () => {
    // Same disagreed leg, but a huge tolerance lets it through — with a
    // relaxed prob floor a ticket can then qualify.
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "L1", modelProbability: 0.9, odds: 1.15 }),
        cand({ fixtureId: "f2", leagueId: "L2", modelProbability: 0.9, odds: 1.15 }),
        cand({ fixtureId: "f3", leagueId: "L3", modelProbability: 0.9, odds: 1.6 }),
      ],
      { disableCalibration: true, marketAgreementTolerance: 0.5, minCombinedProbability: 0.6 }
    );
    expect(result.status).toBe("qualified");
    if (result.status !== "qualified") return;
    expect(result.stats.marketAgreementRejected).toBe(0);
  });
});

// ─── Qualified selection ───────────────────────────────────────────────

describe("selectDailyTicket — qualified", () => {
  test("dc/dnb/1x2 legs can form a qualified ticket (calibration on)", () => {
    // dc_12 raw .8 → cal ≈.84, dnb_home raw .6 → cal ≈.80, 1x2 raw .8 → cal ≈.81.
    // Product ≈ .544 — qualifies under the relaxed 0.5 test floor.
    const legs = [
      cand({ fixtureId: "f1", leagueId: "L1", market: "dc", selection: "12", modelProbability: 0.8 }),
      cand({ fixtureId: "f2", leagueId: "L2", market: "dnb", selection: "home", modelProbability: 0.6 }),
      cand({ fixtureId: "f3", leagueId: "L3", market: "1x2", selection: "away", modelProbability: 0.8 }),
    ];
    for (const l of legs) {
      const cal = calibrateProbability(l.market, l.modelProbability, l.selection);
      l.odds = 1 / (cal - 0.03); // implied = cal - .03 → inside tolerance, EV > 0
    }

    const result = selectDailyTicket(legs, { minCombinedProbability: 0.5 });

    expect(result.status).toBe("qualified");
    if (result.status !== "qualified") return;
    expect(result.ticket.legCount).toBe(3);
    expect(result.ticket.combinedOdds).toBeGreaterThanOrEqual(1.8);
    expect(result.ticket.combinedOdds).toBeLessThanOrEqual(2.4);
    expect(result.ticket.adjustedProbability).toBeGreaterThanOrEqual(0.5);
    expect(new Set(result.ticket.legs.map((l) => l.market))).toEqual(
      new Set(["dc", "dnb", "1x2"])
    );
    // Legs carry calibrated prob + preserved raw prob.
    const dcLeg = result.ticket.legs.find((l) => l.market === "dc")!;
    expect(dcLeg.rawModelProbability).toBeCloseTo(0.8, 6);
    expect(dcLeg.modelProbability).toBeGreaterThan(0.8);
  });

  test("default config can still qualify (razor-edge 4-leg ticket)", () => {
    // Post-calibration the 0.78 bar is barely reachable; with
    // calibration off, four p=.94 legs @1.16 land odds 1.81 and prob
    // .7807 — inside every gate including market agreement
    // (|.94 − .862| = .078 ≤ .08).
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "L1", modelProbability: 0.94, odds: 1.16 }),
        cand({ fixtureId: "f2", leagueId: "L2", modelProbability: 0.94, odds: 1.16 }),
        cand({ fixtureId: "f3", leagueId: "L3", modelProbability: 0.94, odds: 1.16 }),
        cand({ fixtureId: "f4", leagueId: "L4", modelProbability: 0.94, odds: 1.16 }),
      ],
      { disableCalibration: true }
    );

    expect(result.status).toBe("qualified");
    if (result.status !== "qualified") return;
    expect(result.ticket.legCount).toBe(4);
    expect(result.ticket.adjustedProbability).toBeGreaterThanOrEqual(0.78);
  });

  test("picks the highest adjustedProbability ticket, not the highest EV", () => {
    // B+C+D (prob .635, odds 1.815) beats A+B+C+D (prob .571, odds 2.117).
    // All legs pass market agreement (implied = p − .04).
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "A", leagueId: "L1", modelProbability: 0.9, odds: oddsForProb(0.9) }),
        cand({ fixtureId: "B", leagueId: "L2", modelProbability: 0.88, odds: oddsForProb(0.88) }),
        cand({ fixtureId: "C", leagueId: "L3", modelProbability: 0.85, odds: oddsForProb(0.85) }),
        cand({ fixtureId: "D", leagueId: "L4", modelProbability: 0.85, odds: oddsForProb(0.85) }),
      ],
      { disableCalibration: true, minCombinedProbability: 0.55 }
    );

    expect(result.status).toBe("qualified");
    if (result.status !== "qualified") return;
    const fixtureIds = result.ticket.legs.map((l) => l.fixtureId).sort();
    expect(fixtureIds).toEqual(["B", "C", "D"]);
    expect(result.ticket.adjustedProbability).toBeGreaterThanOrEqual(0.55);
  });

  test("adjustedProbability is below the independence product for same-league legs", () => {
    // Same-league pair @ ~1.35 combined odds; correlation discount applies.
    const p = 0.9;
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "same-league", modelProbability: p, odds: oddsForProb(p) }),
        cand({ fixtureId: "f2", leagueId: "same-league", market: "dc", selection: "12", modelProbability: p, odds: oddsForProb(p) }),
      ],
      {
        disableCalibration: true,
        minCombinedProbability: 0.7,
        minCombinedOdds: 1.3,
        maxCombinedOdds: 1.5,
      }
    );

    expect(result.status).toBe("qualified");
    if (result.status !== "qualified") return;
    expect(result.ticket.combinedOdds).toBeCloseTo(oddsForProb(p) ** 2, 3);
    expect(result.ticket.adjustedProbability).toBeLessThan(result.ticket.combinedProbability);
    expect(result.ticket.adjustedProbability).toBeGreaterThanOrEqual(0.7);
  });
});

// ─── Abstention ────────────────────────────────────────────────────────

describe("selectDailyTicket — abstention", () => {
  test("abstains when the best in-band combo misses the probability bar", () => {
    // Pair @1.35² = 1.8225 (in band), prob .75² = .5625 < .78.
    const o = 1.35; // implied .741 vs model .75 → agreement ok
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "L1", modelProbability: 0.75, odds: o }),
        cand({ fixtureId: "f2", leagueId: "L2", modelProbability: 0.75, odds: o }),
      ],
      { disableCalibration: true }
    );

    expect(result.status).toBe("abstained");
    if (result.status !== "abstained") return;
    expect(result.reason.length).toBeGreaterThan(0);
    expect(result.closestMiss).not.toBeNull();
    expect(result.closestMiss!.legCount).toBe(2);
    expect(result.closestMiss!.combinedOdds).toBeCloseTo(1.8225, 3);
    expect(result.closestMiss!.gateFailed).toBe("minCombinedProbability");
    expect(result.closestMiss!.summary).toContain("78%");
  });

  test("abstains honestly on empty input", () => {
    const result = selectDailyTicket([]);
    expect(result.status).toBe("abstained");
    if (result.status !== "abstained") return;
    expect(result.reason).toContain("No candidate");
    expect(result.closestMiss).toBeNull();
  });

  test("respects maxLegsPerLeague — same-league triple cannot qualify", () => {
    const p = 0.9;
    const o = oddsForProb(p);
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "same", modelProbability: p, odds: o }),
        cand({ fixtureId: "f2", leagueId: "same", modelProbability: p, odds: o }),
        cand({ fixtureId: "f3", leagueId: "same", modelProbability: p, odds: o }),
      ],
      {
        disableCalibration: true,
        minCombinedProbability: 0.7,
        minCombinedOdds: 1.5,
        maxCombinedOdds: 1.6,
      }
    );

    expect(result.status).toBe("abstained");
    // Even the relaxed closest-miss run respects the league cap → null.
    if (result.status === "abstained") {
      expect(result.closestMiss).toBeNull();
    }
  });

  test("same-fixture legs are never combined", () => {
    // Two markets on ONE fixture can't form a ticket (excludeSameFixture).
    const result = selectDailyTicket(
      [
        cand({ fixtureId: "f1", leagueId: "L1", modelProbability: 0.9, odds: oddsForProb(0.9) }),
        cand({ fixtureId: "f1", leagueId: "L1", market: "dc", selection: "12", modelProbability: 0.9, odds: oddsForProb(0.9) }),
        cand({ fixtureId: "f2", leagueId: "L2", modelProbability: 0.75, odds: 1.35 }),
      ],
      {
        disableCalibration: true,
        minCombinedProbability: 0.7,
        minCombinedOdds: 1.5,
        maxCombinedOdds: 2.4,
      }
    );

    // Only cross-fixture pairs allowed: .9*.75 = .675 < .70 → abstain,
    // and the relaxed near-miss is a 2-leg pair below the prob floor.
    expect(result.status).toBe("abstained");
    if (result.status === "abstained") {
      expect(result.closestMiss).not.toBeNull();
      expect(result.closestMiss!.legCount).toBe(2);
    }
  });
});
