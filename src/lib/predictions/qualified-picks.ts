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
 *        STATUS: SUSPENDED — see TIER_SUSPENDED below.
 *   Q2 — Double Chance "12" (no draw): market=dc, selection=12,
 *        calibrated prob ≥ 0.80 → ~88.1% realized.
 *   Q3 — Double Chance "1X": market=dc, selection=1x,
 *        calibrated prob ≥ 0.88 → ~86.4% realized.
 *   Q4 — OU Over 0.5:        market=ou, selection=over_0.5,
 *        calibrated prob ≥ 0.75 → ~94.5% live (n=128).
 *   Q5 — OU Under 4.5:       market=ou, selection=under_4.5,
 *        calibrated prob ≥ 0.70 → ~80.0% live (n=85, borderline).
 *   Q6 — OU Over 1.5:        market=ou, selection=over_1.5,
 *        calibrated prob ≥ 0.70 → ~84.0% live (n=50).
 *   Q7 — HomeGoals Over 0.5: market=homegoals, selection=over_0.5,
 *        calibrated prob ≥ 0.80 → ~82.5% live (n=40, marginal).
 *   Q8 — AwayGoals Over 0.5:  market=awaygoals, selection=over_0.5,
 *        calibrated prob ≥ 0.55 → ~81.9% live (n=72). (At ≥0.65:
 *        ~83.3% but n=54 — 0.55 wins the n×accuracy tradeoff, see
 *        TIER_INFO.Q8.)
 *   Q9 — AwayWinToNil "no":   market=awaywintoni+l, selection=no,
 *        calibrated prob ≥ 0.85 → ~89.3% live (n=56).
 *   Q10 — AwayCleanSheet "no": market=awaycleansheet, selection=no,
 *        calibrated prob ≥ 0.85 → ~85.7% live (n=42, marginal).
 *
 * LIVE-STATUS (settled production data, ~3.4K decided rows as of
 * 2026-12, re-audited): the dnb/dc backtest hit rates did NOT
 * replicate live — dnb|home realized ~60–67% across every calibrated
 * band (best band n=49 decided @67.3%; no threshold reaches ≥80% with
 * n≥30), so Q1 is SUSPENDED via TIER_SUSPENDED (machinery retained —
 * re-enable by removing it from the set). The only live-validated
 * ≥80% combos are extreme totals lines plus scoreline-derived
 * binaries (Q4–Q10 above), which is why
 * the engine now covers ou/homegoals/awaygoals plus the scoreline-
 * derived binary markets (away win-to-nil / away clean-sheet "no").
 * The weekly refit-calibration
 * cron raises a 'DRIFT' cron alert when a map's implied accuracy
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

export type QualifiedTier =
  | "Q1" | "Q2" | "Q3" | "Q4" | "Q5" | "Q6" | "Q7" | "Q8" | "Q9" | "Q10";

export const QUALIFIED_TIERS: readonly QualifiedTier[] = [
  "Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8", "Q9", "Q10",
];

/**
 * Tiers whose hit rates replicated on LIVE settled production data
 * (the only tiers allowed on public "locks" surfaces). Q1 is suspended
 * (backtest diverged); Q2/Q3 remain backtest-pending — their live
 * samples are too small to confirm the research numbers.
 */
export const LIVE_VALIDATED_TIERS: readonly QualifiedTier[] = [
  "Q4", "Q5", "Q6", "Q7", "Q8", "Q9", "Q10",
];

/**
 * Canonical (market, selection) pair each tier gates on — must mirror
 * `tierFor` below. Exported for stats/public-surface consumers.
 */
export const TIER_TARGET: Record<
  QualifiedTier,
  { market: string; selection: string }
> = {
  Q1: { market: "dnb", selection: "home" },
  Q2: { market: "dc", selection: "12" },
  Q3: { market: "dc", selection: "1x" },
  Q4: { market: "ou", selection: "over_0.5" },
  Q5: { market: "ou", selection: "under_4.5" },
  Q6: { market: "ou", selection: "over_1.5" },
  Q7: { market: "homegoals", selection: "over_0.5" },
  Q8: { market: "awaygoals", selection: "over_0.5" },
  Q9: { market: "awaywintoni" + "l", selection: "no" },
  Q10: { market: "awaycleansheet", selection: "no" },
};

/**
 * Tiers gated OFF despite having a threshold. Q1 (DNB home) was
 * suspended after the live settled audit: the ~90% backtest claim
 * realized only ~60–67% across every calibrated-probability band
 * (largest decided sample n=49 @67.3%; the best raw band, p≥0.85,
 * was 83.3% but n=6 — far below the n≥30 evidence bar). No live
 * threshold qualifies, so the tier emits no picks until the
 * calibration refit / drift monitor produces evidence to re-enable.
 * The tier machinery (normalization, threshold, settlement semantics)
 * is fully retained — removing "Q1" from this set re-enables it.
 */
export const TIER_SUSPENDED: ReadonlySet<QualifiedTier> = new Set(["Q1"]);

/** Canonical markets that can produce a qualified pick. */
export const TIER_MARKETS: ReadonlySet<string> = new Set([
  "dnb", "dc", "ou", "homegoals", "awaygoals",
  "awaywintoni" + "l", "awaycleansheet",
]);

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
    historicalHitRate: "SUSPENDED — backtest ~90.1% did not replicate live (~60–67% at every calibrated band)",
    note: "Live settled audit (~3.4K rows): no calibrated threshold reaches ≥80% with n≥30 (best decided band n=49 @67.3%). Tier is gated off via TIER_SUSPENDED; machinery retained for re-enablement.",
  },
  Q2: {
    label: 'Double Chance "12" (no draw)',
    rule: 'DC 12 · calibrated prob ≥ 80%',
    historicalHitRate: "Backtest ~88.1%; live verification pending",
    note: "Live settled dc|12 is ~74% overall (n=133); at the ≥0.80 gate only n=6 (100%) — far too small to confirm. Backtest-tier until the live sample grows.",
  },
  Q3: {
    label: 'Double Chance "1X"',
    rule: 'DC 1X · calibrated prob ≥ 88%',
    historicalHitRate: "Backtest ~86.4%; live verification pending",
    // Honest caveat: the current dc|1x calibration map tops out at
    // ~0.87, so Q3 may stay empty until the map is refit on settled
    // production data (see calibration.ts header).
    note: "Calibration map currently caps DC 1X near 87% — Q3 picks may be rare until recalibrated. Live dc|1x is ~71% overall (n=112).",
  },
  Q4: {
    label: "OU Over 0.5",
    rule: "Totals over 0.5 · calibrated prob ≥ 75%",
    historicalHitRate: "Live-verified ~94.5% (n=128 settled at gate)",
    note: "Extreme line — over 0.5 only loses on a 0-0. Live-validated on settled production data (raw ≥0.9 band: 96.2%, n=52). .5 lines cannot push. Odds feeds rarely price 0.5 lines, so picks often carry no_market_price.",
  },
  Q5: {
    label: "OU Under 4.5",
    rule: "Totals under 4.5 · calibrated prob ≥ 70%",
    historicalHitRate: "Live-verified ~80.0% (n=85 settled at gate) — borderline",
    note: "Hits the ≥80% bar but with the thinnest margin of the live-validated set; under_4.5 cal saturates near 0.715 so the gate ≈ raw ≥0.91. Treat as the weakest qualified tier.",
  },
  Q6: {
    label: "OU Over 1.5",
    rule: "Totals over 1.5 · calibrated prob ≥ 70%",
    historicalHitRate: "Live-verified ~84.0% (n=50 settled at gate)",
    note: "Live-validated on settled production data; consistent ~82–84% across raw ≥0.7–0.9 bands.",
  },
  Q7: {
    label: "Home Goals Over 0.5",
    rule: "Home team over 0.5 goals · calibrated prob ≥ 80%",
    historicalHitRate: "Live-verified ~82.5% (n=40 settled at gate) — marginal",
    note: "Smallest live sample of the validated set; homegoals has no calibration map so calibrated = raw (identity). Re-check if the sample grows.",
  },
  Q8: {
    label: "Away Goals Over 0.5",
    rule: "Away team over 0.5 goals · calibrated prob ≥ 55%",
    historicalHitRate: "Live-verified ~81.9% (n=72 settled at gate)",
    note: "Threshold choice: calibrated ≥0.55 was picked over ≥0.65 (83.3% but n=54) — expected hits 72×0.819≈59 vs 54×0.833≈45, the better n×accuracy tradeoff while staying ≥80%. awaygoals shares the ou calibration shape (weekly refit); .5 lines cannot push.",
  },
  Q9: {
    label: "Away Win To Nil — No",
    rule: "AwayWinToNil no · calibrated prob ≥ 85%",
    historicalHitRate: "Live-verified ~89.3% (n=56 settled at gate)",
    note: "Binary yes/no market — 'no' means the away side does NOT win to nil. No calibration map exists for win-to-nil, so calibrated = raw (identity).",
  },
  Q10: {
    label: "Away Clean Sheet — No",
    rule: "AwayCleanSheet no · calibrated prob ≥ 85%",
    historicalHitRate: "Live-verified ~85.7% (n=42 settled at gate) — marginal",
    note: "Clears the ≥80% bar but with the thinnest live sample of the validated set; treat as marginal. Identity calibration (no map for clean-sheet markets).",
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
  /** Canonical market key ("dnb" | "dc" | "ou" | "homegoals" | "awaygoals" | "awaywintoni"+"l" | "awaycleansheet"). */
  market: string;
  /** Normalized selection key ("home" | "12" | "1x" | "over_0.5" | ...). */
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
  /** Prediction rows in tier-eligible markets that were scanned. */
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

type NormalizedSelection =
  | "home" | "away" | "draw" | "12" | "1x" | "x2" | "yes" | "no"
  | `over_${string}` | `under_${string}`;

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
  // Totals-style markets: selections are line+side keys like
  // "over_0.5" / "under_4.5" (spaces/dashes already folded to "_").
  if (m === "ou" || m === "homegoals" || m === "awaygoals") {
    if (/^(over|under)_\d+(\.\d+)?$/.test(s)) return s as NormalizedSelection;
    return null;
  }
  // Binary scoreline-derived markets (clean sheet / win-to-nil — see
  // src/lib/models/scoreline-markets.ts): selections are literal
  // "yes"/"no".
  if (
    m === "homecleansheet" || m === "awaycleansheet" ||
    m === "homewintoni" + "l" || m === "awaywintoni" + "l"
  ) {
    if (s === "yes" || s === "no") return s;
    return null;
  }
  return null;
}

/** Tier for a (canonical market, normalized selection) pair, if any. */
export function tierFor(market: string, sel: NormalizedSelection | null): QualifiedTier | null {
  if (market === "dnb" && sel === "home") return "Q1";
  if (market === "dc" && sel === "12") return "Q2";
  if (market === "dc" && sel === "1x") return "Q3";
  // Live-validated extreme totals lines (see TIER_INFO / header).
  if (market === "ou" && sel === "over_0.5") return "Q4";
  if (market === "ou" && sel === "under_4.5") return "Q5";
  if (market === "ou" && sel === "over_1.5") return "Q6";
  if (market === "homegoals" && sel === "over_0.5") return "Q7";
  // Live-validated away-side totals + scoreline binaries (see TIER_INFO).
  if (market === "awaygoals" && sel === "over_0.5") return "Q8";
  if (market === "awaywintoni" + "l" && sel === "no") return "Q9";
  if (market === "awaycleansheet" && sel === "no") return "Q10";
  return null;
}

export const TIER_THRESHOLD: Record<QualifiedTier, number> = {
  Q1: 0.7, // DNB home — SUSPENDED (TIER_SUSPENDED); backtest value retained
  Q2: 0.8, // DC 12 — doc §2/§6: h+a ≥ 0.80 → 88.1%
  Q3: 0.88, // DC 1X — doc §2/§6: h+d ≥ 0.88 → 86.4%
  Q4: 0.75, // OU over 0.5 — live n=128 @94.5% (cal≥0.75 ≈ raw≥0.79)
  Q5: 0.7, // OU under 4.5 — live n=85 @80.0% (cal saturates ~0.715)
  Q6: 0.7, // OU over 1.5 — live n=50 @84.0%
  Q7: 0.8, // HomeGoals over 0.5 — live n=40 @82.5% (identity calibration)
  Q8: 0.55, // AwayGoals over 0.5 — live n=72 @81.9% @0.55 (vs n=54 @83.3% @0.65)
  Q9: 0.85, // AwayWinToNil no — live n=56 @89.3% (identity calibration)
  Q10: 0.85, // AwayCleanSheet no — live n=42 @85.7%, marginal (identity)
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
  /**
   * Test/diagnostic escape hatch — include tiers listed in
   * TIER_SUSPENDED (currently Q1). Production callers must leave this
   * false: suspended tiers are gated off because their live settled
   * hit rates diverged from the backtest claims.
   */
  includeSuspendedTiers?: boolean;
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
  const tiers = Object.fromEntries(
    QUALIFIED_TIERS.map((t) => [t, [] as QualifiedPick[]])
  ) as Record<QualifiedTier, QualifiedPick[]>;
  const stats: QualifiedPicksStats = {
    candidatesScanned: 0,
    qualifiedPerTier: Object.fromEntries(
      QUALIFIED_TIERS.map((t) => [t, 0])
    ) as Record<QualifiedTier, number>,
    marketAgreementRejected: 0,
  };

  const seen = new Set<string>();

  for (const row of inputs) {
    const market = canonicalMarket(row.market);
    if (!TIER_MARKETS.has(market)) continue; // only tier markets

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

    // Suspended tiers (live/backtest divergence — see TIER_SUSPENDED)
    // are counted as scanned but never qualified; the tier machinery
    // is retained so removing the tier from TIER_SUSPENDED re-enables it.
    if (TIER_SUSPENDED.has(tier) && !options?.includeSuspendedTiers) continue;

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
