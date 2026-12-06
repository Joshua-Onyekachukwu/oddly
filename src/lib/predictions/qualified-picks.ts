/**
 * Qualified Predictions — productized "high-confidence" tiers.
 *
 * Pure selection logic (no DB, no I/O) implementing the validated
 * tiers from docs/experiments/NINETY-PERCENT-RESEARCH.md (walk-forward
 * replay over 27,314 matches, 2021-07 → 2026-05):
 *
 *   Q1 — Draw-No-Bet Home:  market=dnb, selection=home,
 *        calibrated P(home) ≥ 0.70 → ~90.1% realized on DECIDED bets
 *        (draws are pushes/refunds under standard DNB settlement —
 *        see `settledOutcome` on each pick; pushes are never losses).
 *   Q2 — Double Chance "12" (no draw): market=dc, selection=12,
 *        calibrated prob ≥ 0.80 → ~88.1% realized.
 *   Q3 — Double Chance "1X": market=dc, selection=1x,
 *        calibrated prob ≥ 0.88 → ~86.4% realized.
 *
 * LIVE-STATUS (settled production data, ~3.1K decided rows as of
 * 2026-12): the backtest hit rates above are NOT yet confirmed live —
 * e.g. dnb|home at the Q1 gate realized ~57% (n=79 decided), dc|12
 * ~76% overall (n=117), dc|1x ~69% (n=116). No dnb/dc threshold reaches
 * ≥80% live with n≥30, so thresholds stay at the backtest values and
 * the tiers are labelled honestly below; the weekly refit-calibration
 * cron now raises a 'DRIFT' cron alert when a map's implied accuracy
 * diverges >15pp from live (see calibration-refit.ts).
 *
 * Pipeline (mirrors src/lib/tickets/ticket-of-day.ts):
 *   1. CALIBRATION — raw model_probability is mapped through
 *      calibrateProbability(market, p, selection) BEFORE thresholding;
 *      the research thresholds were fit on post-recalibration probs.
 *   2. MARKET AGREEMENT — when decimal odds exist, a pick only
 *      qualifies if |calibratedProb − 1/odds| ≤ 0.08 (same tolerance
 *      as ticket-of-day: single-outcome implied prob carries the
 *      ~5–8% bookmaker margin). Picks with NO odds still qualify but
 *      are flagged `no_market_price` — the market-agreement check
 *      could not be verified for them.
 */

import { canonicalMarket, impliedProbability } from "../rollover/engine";
import { calibrateProbability } from "../models/calibration";

// ─── Public types ─────────────────────────────────────────────────────

export type QualifiedTier = "Q1" | "Q2" | "Q3";

export const QUALIFIED_TIERS: readonly QualifiedTier[] = ["Q1", "Q2", "Q3"];

/** |calibrated − implied| tolerance — identical to TICKET_OF_DAY_CONFIG. */
export const MARKET_AGREEMENT_TOLERANCE = 0.08;

/** Human-facing tier metadata (research-doc numbers, no hype). */
export const TIER_INFO: Record<
  QualifiedTier,
  { label: string; rule: string; historicalHitRate: string; note?: string }
> = {
  Q1: {
    label: "Draw-No-Bet Home",
    rule: "DNB home · calibrated prob ≥ 70%",
    historicalHitRate: "Backtest ~90.1% of decided bets (draws refund); live verification pending",
    note: "Walk-forward validated on 27K matches; ~14% of selections push (stake refunded). Live settled sample is still small — treat as backtest-tier until the divergence monitor clears it.",
  },
  Q2: {
    label: 'Double Chance "12" (no draw)',
    rule: 'DC 12 · calibrated prob ≥ 80%',
    historicalHitRate: "Backtest ~88.1%; live verification pending",
    note: "Live settled dc|12 is ~76% overall (n=117) — the ≥80% claim holds only in the top probability band so far.",
  },
  Q3: {
    label: 'Double Chance "1X"',
    rule: 'DC 1X · calibrated prob ≥ 88%',
    historicalHitRate: "Backtest ~86.4%; live verification pending",
    // Honest caveat: the current dc|1x calibration map tops out at
    // ~0.87, so Q3 may stay empty until the map is refit on settled
    // production data (see calibration.ts header).
    note: "Calibration map currently caps DC 1X near 87% — Q3 picks may be rare until recalibrated. Live dc|1x is ~69% overall (n=116).",
  },
};

/** One prediction row fed into the selector (already latest-per-key). */
export interface QualifiedPickInput {
  fixtureId: string;
  fixtureLabel?: string;
  kickoffTime?: string | null;
  /** Raw market key as stored in `predictions.market` (any case). */
  market: string;
  /** Raw selection key as stored in `predictions.selection` (any case). */
  selection: string;
  /** RAW (pre-calibration) model probability, 0..1. */
  modelProbability: number;
  /** Best available decimal odds (>1); null/undefined → no_market_price. */
  odds?: number | null;
  dataQualityScore?: number | null;
  /**
   * Optional settled outcome for push accounting, e.g. "home" | "draw" |
   * "away" (or "1" | "x" | "2"). Only interpreted for DNB picks; absent
   * → `settledOutcome` stays null (pending).
   */
  result?: string | null;
  /** Source prediction row id for traceability. */
  sourceId?: string | null;
}

export interface QualifiedPick {
  fixtureId: string;
  fixtureLabel?: string;
  kickoffTime?: string | null;
  /** Canonical market key ("dnb" | "dc"). */
  market: string;
  /** Normalized selection key ("home" | "12" | "1x"). */
  selection: string;
  tier: QualifiedTier;
  /** Pre-calibration model probability. */
  rawProb: number;
  /** Post-calibration probability — the value the tier gate used. */
  calibratedProb: number;
  /** Decimal odds, or null when no market price was available. */
  odds: number | null;
  /** 1/odds — bookmaker implied probability (includes margin). */
  impliedProb: number | null;
  /**
   * true/false when odds existed and the agreement check ran;
   * null when there was no market price to check against.
   */
  agreementOk: boolean | null;
  /** Honest flags — currently only "no_market_price". */
  flags: string[];
  dataQualityScore: number | null;
  /**
   * DNB settlement semantics: a draw is a PUSH (stake refunded), never
   * a loss. "win" | "loss" | "push" when `result` was supplied, else null.
   */
  settledOutcome: "win" | "loss" | "push" | null;
  sourceId?: string | null;
}

export interface QualifiedPicksStats {
  /** Prediction rows in eligible markets (dnb/dc) that were scanned. */
  candidatesScanned: number;
  qualifiedPerTier: Record<QualifiedTier, number>;
  /** Rows dropped because calibrated prob disagreed with market odds. */
  marketAgreementRejected: number;
}

export interface QualifiedPicksResult {
  tiers: Record<QualifiedTier, QualifiedPick[]>;
  stats: QualifiedPicksStats;
}

// ─── Selection normalization ──────────────────────────────────────────

type NormalizedSelection = "home" | "away" | "draw" | "12" | "1x" | "x2" | "yes" | "no";

const DC_ALIASES: Record<string, "12" | "1x" | "x2"> = {
  "12": "12", "1_2": "12", home_away: "12", home_or_away: "12",
  "1x": "1x", "1_x": "1x", home_draw: "1x", home_or_draw: "1x",
  x2: "x2", "x_2": "x2", draw_away: "x2", draw_or_away: "x2",
};

/**
 * Normalize a raw selection string for the tier logic. Returns null for
 * selections that can't participate in any qualified tier.
 * (candidates.ts keeps its own private normKey for odds-map keys; this
 * is the tier-facing canonical form.)
 */
export function normalizeSelection(market: string, selection: string): NormalizedSelection | null {
  const m = canonicalMarket(market);
  const s = (selection || "")
    .toLowerCase()
    .trim()
    .replace(/[\s\-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!s) return null;

  if (m === "dnb") {
    if (s === "home" || s === "1" || s === "home_dnb") return "home";
    if (s === "away" || s === "2" || s === "away_dnb") return "away";
    return null;
  }
  if (m === "dc") {
    return DC_ALIASES[s] ?? null;
  }
  return null;
}

/** Tier for a (canonical market, normalized selection) pair, if any. */
function tierFor(market: string, sel: NormalizedSelection | null): QualifiedTier | null {
  if (market === "dnb" && sel === "home") return "Q1";
  if (market === "dc" && sel === "12") return "Q2";
  if (market === "dc" && sel === "1x") return "Q3";
  return null;
}

const TIER_THRESHOLD: Record<QualifiedTier, number> = {
  Q1: 0.7, // DNB home — doc §2/§6: fin[0] ≥ 0.70 → 90.1% decided
  Q2: 0.8, // DC 12 — doc §2/§6: h+a ≥ 0.80 → 88.1%
  Q3: 0.88, // DC 1X — doc §2/§6: h+d ≥ 0.88 → 86.4%
};

// ─── DNB settlement ───────────────────────────────────────────────────

function normalizeResult(r?: string | null): "home" | "draw" | "away" | null {
  const s = (r || "").toLowerCase().trim();
  if (["home", "1", "h"].includes(s)) return "home";
  if (["draw", "x", "d"].includes(s)) return "draw";
  if (["away", "2", "a"].includes(s)) return "away";
  return null;
}

/**
 * DNB outcome for a settled fixture. Draws are PUSHES (stake refunded)
 * under standard draw-no-bet settlement — the doc's primary hit-rate
 * convention excludes them from decided bets rather than counting them
 * as losses.
 */
export function dnbSettlement(
  selection: NormalizedSelection | null,
  result?: string | null
): "win" | "loss" | "push" | null {
  const res = normalizeResult(result);
  if (!res || (selection !== "home" && selection !== "away")) return null;
  if (res === "draw") return "push";
  return res === selection ? "win" : "loss";
}

// ─── Selector ─────────────────────────────────────────────────────────

export interface QualifiedPicksOptions {
  /**
   * Test/diagnostic escape hatch — bypasses the calibration layer
   * (same convention as TICKET_OF_DAY_CONFIG.disableCalibration).
   * Production callers must leave this false: the research thresholds
   * were fit on post-recalibration probabilities.
   */
  disableCalibration?: boolean;
}

/**
 * Select qualified picks from prediction rows.
 *
 * @param inputs Latest prediction per (fixture, market, selection),
 *               with optional best-available decimal odds attached.
 * @param options Optional overrides (tests only — see disableCalibration).
 */
export function selectQualifiedPicks(
  inputs: QualifiedPickInput[],
  options?: QualifiedPicksOptions
): QualifiedPicksResult {
  const tiers: Record<QualifiedTier, QualifiedPick[]> = { Q1: [], Q2: [], Q3: [] };
  const stats: QualifiedPicksStats = {
    candidatesScanned: 0,
    qualifiedPerTier: { Q1: 0, Q2: 0, Q3: 0 },
    marketAgreementRejected: 0,
  };

  const seen = new Set<string>();

  for (const row of inputs) {
    const market = canonicalMarket(row.market);
    if (market !== "dnb" && market !== "dc") continue; // only tier markets

    const prob = Number(row.modelProbability);
    if (!Number.isFinite(prob) || prob <= 0 || prob >= 1) continue;

    const sel = normalizeSelection(market, row.selection);
    const tier = tierFor(market, sel);
    if (!tier || !sel) continue;

    // Defensive dedupe — callers should pass latest-per-key already.
    const dedupeKey = `${row.fixtureId}|${market}|${sel}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    stats.candidatesScanned++;

    // ── Stage 1: calibration BEFORE thresholding ──────────────────────
    const calibratedProb = options?.disableCalibration
      ? prob
      : calibrateProbability(market, prob, row.selection);
    if (calibratedProb < TIER_THRESHOLD[tier]) continue;

    // ── Stage 2: market agreement (only when a price exists) ──────────
    const odds =
      row.odds != null && Number.isFinite(Number(row.odds)) && Number(row.odds) > 1
        ? Number(row.odds)
        : null;
    const impliedProb = odds != null ? impliedProbability(odds) : null;
    const flags: string[] = [];
    let agreementOk: boolean | null = null;

    if (odds != null && impliedProb != null) {
      agreementOk = Math.abs(calibratedProb - impliedProb) <= MARKET_AGREEMENT_TOLERANCE;
      if (!agreementOk) {
        stats.marketAgreementRejected++;
        continue; // model strongly disagrees with the market — drop honestly
      }
    } else {
      flags.push("no_market_price");
    }

    tiers[tier].push({
      fixtureId: row.fixtureId,
      fixtureLabel: row.fixtureLabel,
      kickoffTime: row.kickoffTime ?? null,
      market,
      selection: sel,
      tier,
      rawProb: prob,
      calibratedProb,
      odds,
      impliedProb,
      agreementOk,
      flags,
      dataQualityScore:
        row.dataQualityScore != null && Number.isFinite(Number(row.dataQualityScore))
          ? Number(row.dataQualityScore)
          : null,
      settledOutcome: market === "dnb" ? dnbSettlement(sel, row.result) : null,
      sourceId: row.sourceId ?? null,
    });
  }

  // Deterministic ordering: highest calibrated confidence first,
  // then earliest kickoff.
  for (const tier of QUALIFIED_TIERS) {
    tiers[tier].sort(
      (a, b) =>
        b.calibratedProb - a.calibratedProb ||
        String(a.kickoffTime ?? "").localeCompare(String(b.kickoffTime ?? ""))
    );
    stats.qualifiedPerTier[tier] = tiers[tier].length;
  }

  return { tiers, stats };
}
