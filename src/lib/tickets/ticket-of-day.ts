/**
 * Ticket of the Day — daily high-confidence multi-leg accumulator.
 *
 * Pure selection logic (no DB, no I/O) on top of the rollover engine
 * (src/lib/rollover/engine.ts). Where the rollover recommendation returns
 * up to `topTickets` ~2.00-band tickets, this module picks THE single
 * best ticket for the day under a stricter, probability-first config and
 * — critically — supports HONEST ABSTENTION: when nothing clears the
 * combined-probability bar, the result says so plainly instead of
 * forcing a ticket.
 *
 * Model-trust pipeline (added after the walk-forward simulation on
 * 27,314 replay matches showed BTTS/O-U legs are ~coin flips and the
 * old config lost money):
 *
 *   0a. CALIBRATION — every candidate's modelProbability is replaced by
 *       calibrateProbability(market, p, selection) BEFORE the engine
 *       sees it, so all engine gates (minLegProbability, EV,
 *       minCombinedProbability) operate on estimated TRUE win
 *       probabilities. The raw model prob is preserved on the leg as
 *       `rawModelProbability` for display; ticket legs therefore carry
 *       the CALIBRATED prob in `modelProbability`.
 *   0b. MARKET AGREEMENT — a leg only qualifies when the calibrated
 *       model prob agrees with the bookmaker implied prob (1/odds)
 *       within `marketAgreementTolerance`. Single-outcome implied prob
 *       includes the bookmaker margin (~5–8%), so a model prob equal to
 *       fair value reads ~5% BELOW implied — the default tolerance of
 *       0.08 absorbs that margin while still rejecting legs where the
 *       model strongly disagrees with the market.
 *   1. buildRolloverTickets with TICKET_OF_DAY_CONFIG
 *   2. rank surviving tickets by adjustedProbability desc, then adjustedEv desc
 *   3. qualified → return the top ticket
 *      abstained → re-run with the probability floor relaxed to 0 purely
 *                  to identify the closest near-miss (highest-probability
 *                  in-band combination that failed the floor), then
 *                  report the abstention reason.
 */

import {
  DEFAULT_ROLLOVER_CONFIG,
  RolloverCandidate,
  RolloverEngineConfig,
  RolloverEngineResult,
  RolloverTicket,
  buildRolloverTickets,
  canonicalMarket,
  impliedProbability,
} from "../rollover/engine";
import { calibrateProbability } from "../models/calibration";

/**
 * Ticket-of-day thresholds — based on DEFAULT_ROLLOVER_CONFIG but tuned
 * for a single high-confidence daily accumulator:
 *   - 2–4 legs (a real accumulator, not a single pick)
 *   - wider odds band 1.80–2.40 around the 2.00 target so multi-leg
 *     tickets can actually qualify
 *   - the abstention bar: combined (correlation-adjusted) probability
 *     must be >= 0.70 — roughly "7-in-10 the ticket wins"
 *   - per-leg probability >= 0.60, per-leg EV >= -0.02 (hair-trigger
 *     negative allowed per leg since the TICKET is probability-gated;
 *     EV is still reported honestly)
 *   - same-fixture legs excluded, max 2 legs per league, correlation
 *     discounting kept on
 *   - markets restricted to 1x2 / dc / dnb: the replay showed BTTS and
 *     O/U probabilities are barely calibrated, so they are excluded from
 *     sure-tickets entirely (they remain in predictions / value bets)
 */
export const TICKET_OF_DAY_CONFIG: TicketOfDayConfig = {
  ...DEFAULT_ROLLOVER_CONFIG,
  targetCombinedOdds: 2.0,
  minCombinedOdds: 1.8,
  maxCombinedOdds: 2.4,
  minLegs: 2,
  maxLegs: 4,
  minLegProbability: 0.6,
  minLegEv: -0.02,
  minCombinedProbability: 0.78,
  topTickets: 10,
  allowedMarkets: ["1x2", "dc", "dnb"],
  excludeSameFixture: true,
  maxLegsPerLeague: 2,
  correlationDiscountEnabled: true,
  /**
   * |calibrated model prob − bookmaker implied prob (1/odds)| must be
   * <= this for a leg to qualify. Default 0.08: single-outcome implied
   * prob carries ~5–8% bookmaker margin, so fair-value model probs sit
   * ~5% BELOW implied — 0.08 absorbs the margin while still catching
   * genuine model-vs-market disagreement.
   */
  marketAgreementTolerance: 0.08,
  /** Test/diagnostic escape hatch — bypasses the calibration layer. */
  disableCalibration: false,
};

/** Ticket-of-day config = engine config + model-trust knobs. */
export interface TicketOfDayConfig extends RolloverEngineConfig {
  /** See TICKET_OF_DAY_CONFIG.marketAgreementTolerance. */
  marketAgreementTolerance: number;
  /** See TICKET_OF_DAY_CONFIG.disableCalibration. */
  disableCalibration: boolean;
}

/** Which gate the closest near-miss combination failed. */
export type DailyTicketMissGate =
  | "minCombinedProbability"
  | "no_combinations_in_band"
  | "no_qualified_candidates"
  | "no_candidates"
  | "market_disagreement";

/** Description of the best near-miss when the day abstains. */
export interface DailyTicketClosestMiss {
  legCount: number;
  combinedOdds: number;
  /** Correlation-adjusted joint probability of the near-miss ticket. */
  adjustedProbability: number;
  /** Raw independence product for transparency. */
  combinedProbability: number;
  gateFailed: DailyTicketMissGate;
  /** One-line human summary, e.g. "3-leg @1.95 reached 64.2% — below the 70% bar". */
  summary: string;
}

/** Scan stats surfaced to API/UI for transparency. */
export interface DailyTicketStats {
  combinationsEvaluated: number;
  qualifiedCount: number;
  engineReason: RolloverEngineResult["reason"];
  /** True when candidate probabilities were run through calibration. */
  calibrationApplied: boolean;
  /** Legs dropped by the model-vs-bookmaker agreement filter. */
  marketAgreementRejected: number;
}

/** A leg rejected by the market-agreement filter, for auditability. */
export interface MarketAgreementRejection {
  fixtureId: string;
  market: string;
  selection: string;
  calibratedProbability: number;
  impliedProbability: number;
}

export type DailyTicketSelection =
  | {
      status: "qualified";
      ticket: RolloverTicket;
      closestMiss: DailyTicketClosestMiss | null;
      stats: DailyTicketStats;
    }
  | {
      status: "abstained";
      /** Plain-language reason the day produced no ticket. */
      reason: string;
      closestMiss: DailyTicketClosestMiss | null;
      /** Legs rejected by market disagreement (empty when none). */
      marketAgreementRejected: MarketAgreementRejection[];
      stats: DailyTicketStats;
    };

interface ClosestMissResult {
  miss: DailyTicketClosestMiss;
  /** "fixtureId|market|selection" keys of the near-miss legs. */
  legKeys: string[];
}

function legKey(fixtureId: string, market: string, selection: string): string {
  return `${fixtureId}|${canonicalMarket(market)}|${(selection || "").toLowerCase().trim()}`;
}

function statsOf(
  result: RolloverEngineResult,
  calibrationApplied: boolean,
  marketAgreementRejected: number
): DailyTicketStats {
  return {
    combinationsEvaluated: result.combinationsEvaluated,
    qualifiedCount: result.qualifiedCount,
    engineReason: result.reason,
    calibrationApplied,
    marketAgreementRejected,
  };
}

/**
 * Find the closest near-miss: the highest-adjusted-probability in-band
 * combination that exists once the combined-probability floor is lifted.
 * Returns null when not even the relaxed engine produced an in-band combo
 * (the blocker is then odds formation / leg qualification, not the bar).
 */
function findClosestMissInternal(
  candidates: RolloverCandidate[],
  config: RolloverEngineConfig,
  primaryReason: RolloverEngineResult["reason"]
): ClosestMissResult | null {
  const gateFailed: DailyTicketMissGate =
    primaryReason === "no_qualified_candidates"
      ? "no_qualified_candidates"
      : primaryReason === "no_candidates"
        ? "no_candidates"
        : "no_combinations_in_band";

  // Lift ONLY the probability floor — every other gate (per-leg
  // probability, per-leg EV, odds band, same-fixture/league rules,
  // correlation discount) stays identical, so the near-miss is a ticket
  // that genuinely reached the odds band but missed the confidence bar.
  const relaxed = buildRolloverTickets(candidates, {
    ...config,
    minCombinedProbability: 0,
  });
  if (relaxed.tickets.length === 0) return null;

  const best = [...relaxed.tickets].sort(
    (a, b) =>
      b.adjustedProbability - a.adjustedProbability ||
      b.adjustedEv - a.adjustedEv
  )[0];

  const failedProbFloor = best.adjustedProbability < config.minCombinedProbability;
  const gate: DailyTicketMissGate = failedProbFloor
    ? "minCombinedProbability"
    : gateFailed;

  return {
    miss: {
      legCount: best.legCount,
      combinedOdds: best.combinedOdds,
      adjustedProbability: best.adjustedProbability,
      combinedProbability: best.combinedProbability,
      gateFailed: gate,
      summary:
        `${best.legCount}-leg @${best.combinedOdds.toFixed(2)} reached ` +
        `${(best.adjustedProbability * 100).toFixed(1)}% combined probability` +
        (failedProbFloor
          ? ` — below the ${(config.minCombinedProbability * 100).toFixed(0)}% bar`
          : " — did not clear the odds band"),
    },
    legKeys: best.legs.map((l) => legKey(l.fixtureId, l.market, l.selection)),
  };
}

/**
 * Select THE daily ticket of the day.
 *
 * Pipeline: calibration → market-agreement filter → rollover engine.
 *
 * @param candidates  RolloverCandidate[] from fetchRolloverCandidates
 * @param config      Optional partial overrides merged onto
 *                    TICKET_OF_DAY_CONFIG (used by tests; supports
 *                    `disableCalibration` and `marketAgreementTolerance`).
 */
export function selectDailyTicket(
  candidates: RolloverCandidate[],
  config?: Partial<TicketOfDayConfig>
): DailyTicketSelection {
  const merged: TicketOfDayConfig = { ...TICKET_OF_DAY_CONFIG, ...config };
  const calibrationApplied = !merged.disableCalibration;

  // ── Stage 0a: per-market calibration ────────────────────────────────
  // The engine gates on modelProbability, so we hand it the calibrated
  // (estimated true) probability. The raw model prob rides along on
  // `rawModelProbability` for display — ticket legs therefore report the
  // calibrated value in `modelProbability`.
  const prepared: RolloverCandidate[] = candidates.map((c) => {
    if (!calibrationApplied) return { ...c };
    const calibrated = calibrateProbability(c.market, c.modelProbability, c.selection);
    return {
      ...c,
      modelProbability: calibrated,
      rawModelProbability: c.modelProbability,
    };
  });

  // ── Stage 0b: model ↔ bookmaker agreement filter ────────────────────
  // impliedProb = 1/odds is the single-outcome implied probability —
  // it includes the bookmaker margin (~5–8%), so a model prob at fair
  // value sits ~5% BELOW implied. marketAgreementTolerance (default
  // 0.08) absorbs that margin; legs outside the band disagree with the
  // market and are dropped before the engine sees them.
  const agreed: RolloverCandidate[] = [];
  const disagreed: MarketAgreementRejection[] = [];
  for (const c of prepared) {
    if (!Number.isFinite(c.odds) || c.odds <= 1) {
      // Let the engine report invalid_odds rather than masking it here.
      agreed.push(c);
      continue;
    }
    const implied = impliedProbability(c.odds);
    if (Math.abs(c.modelProbability - implied) <= merged.marketAgreementTolerance) {
      agreed.push(c);
    } else {
      disagreed.push({
        fixtureId: c.fixtureId,
        market: canonicalMarket(c.market),
        selection: (c.selection || "").toLowerCase(),
        calibratedProbability: c.modelProbability,
        impliedProbability: implied,
      });
    }
  }

  const stats = (result: RolloverEngineResult): DailyTicketStats =>
    statsOf(result, calibrationApplied, disagreed.length);

  // Every leg disagreed with the market — abstain honestly without
  // pretending the engine ran.
  if (prepared.length > 0 && agreed.length === 0) {
    return {
      status: "abstained",
      reason:
        `All ${prepared.length} candidate legs failed the market-agreement ` +
        `check (|calibrated model prob − bookmaker implied prob| > ` +
        `${merged.marketAgreementTolerance}) — the model and the market ` +
        `disagree everywhere today. No ticket.`,
      closestMiss: null,
      marketAgreementRejected: disagreed,
      stats: {
        combinationsEvaluated: 0,
        qualifiedCount: 0,
        engineReason: "no_qualified_candidates",
        calibrationApplied,
        marketAgreementRejected: disagreed.length,
      },
    };
  }

  const result = buildRolloverTickets(agreed, merged);

  if (result.tickets.length > 0) {
    // Single best ticket: highest correlation-adjusted probability first
    // (the confidence bar), then highest adjusted EV as tiebreak.
    const best = [...result.tickets].sort(
      (a, b) =>
        b.adjustedProbability - a.adjustedProbability ||
        b.adjustedEv - a.adjustedEv
    )[0];
    return {
      status: "qualified",
      ticket: best,
      closestMiss: null,
      stats: stats(result),
    };
  }

  // ── Abstention: find the closest near-miss ──────────────────────────
  // First look inside the agreement-passing pool (the honest near-miss).
  let closest = findClosestMissInternal(agreed, merged, result.reason);
  let closestMiss = closest?.miss ?? null;

  // If the agreement filter left nothing that could even reach the odds
  // band, check whether a near-miss exists among the calibrated-but-
  // disagreed legs — that surfaces "market_disagreement" as the reason
  // nothing qualified, rather than a generic "no combinations".
  if (closestMiss == null && disagreed.length > 0) {
    const alt = findClosestMissInternal(prepared, merged, "no_qualified_candidates");
    if (alt) {
      const disagreedKeys = new Set(
        disagreed.map((d) => legKey(d.fixtureId, d.market, d.selection))
      );
      const usesDisagreedLeg = alt.legKeys.some((k) => disagreedKeys.has(k));
      if (usesDisagreedLeg) {
        closestMiss = {
          ...alt.miss,
          gateFailed: "market_disagreement",
          summary:
            alt.miss.summary +
            ` — best available legs disagreed with bookmaker odds ` +
            `(tolerance ${merged.marketAgreementTolerance})`,
        };
      }
    }
  }

  let reason = result.message;
  if (disagreed.length > 0) {
    reason +=
      ` Additionally, ${disagreed.length} leg(s) were excluded because the ` +
      `calibrated model probability disagreed with bookmaker implied odds.`;
  }

  return {
    status: "abstained",
    reason,
    closestMiss,
    marketAgreementRejected: disagreed,
    stats: stats(result),
  };
}
