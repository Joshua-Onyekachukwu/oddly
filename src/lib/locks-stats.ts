import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { canonicalMarket } from "@/lib/rollover/engine";
import {
  calibrateProbability,
  primeCalibrationOverrides,
} from "@/lib/models/calibration";
import {
  normalizeSelection,
  tierFor,
  TIER_INFO,
  TIER_SUSPENDED,
  TIER_THRESHOLD,
  QUALIFIED_TIERS,
  LIVE_VALIDATED_TIERS,
  TIER_TARGET,
  type QualifiedTier,
} from "@/lib/predictions/qualified-picks";

/**
 * Public "Locks & Edges" aggregation.
 *
 * Computes LIVE settled hit rates for each qualified tier directly from
 * the `predictions` table — the same gating the pick selector uses:
 * a settled row counts toward a tier only when its market|selection maps
 * to that tier AND its post-calibration probability meets the tier's
 * threshold (TIER_THRESHOLD). Calibration uses the same DB-fitted
 * champion maps as the live selector (primeCalibrationOverrides).
 *
 * Used by both the public API route (`/api/v1/locks-stats`) and the
 * public marketing page (`/locks`) so numbers are never duplicated.
 *
 * Honesty conventions (mirrors src/lib/track-record.ts):
 *   - "void" settlements (e.g. DNB draws = pushes) are excluded from
 *     decided samples but counted separately.
 *   - Tiers need >= MIN_SAMPLE settled decided rows before a hit rate
 *     is shown; below that the rate is null and flagged insufficient.
 *   - Suspended/backtest tiers are returned with their status so the
 *     page can label them instead of hiding them.
 */

const supabaseAdmin = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const WINDOW_DAYS = 365;
const MAX_ROWS = 50000;
const PAGE_SIZE = 1000;
export const LOCKS_MIN_SAMPLE = 30;

export type TierStatus = "live" | "backtest" | "suspended";

export interface TierLiveStats {
  /** Decided settlements (correct + wrong) at/above the tier gate. */
  settled: number;
  hits: number;
  /** Voided/pushed settlements at/above the gate (excluded from rate). */
  void: number;
  /** Percentage 0–100 with one decimal; null when insufficient/empty. */
  hitRate: number | null;
  sufficient: boolean;
}

/** Same stats computed over ALL settled rows for the tier's market|selection. */
export interface TierAllStats {
  settled: number;
  hits: number;
  hitRate: number | null;
}

export interface LocksTier {
  tier: QualifiedTier;
  label: string;
  rule: string;
  historicalHitRate: string;
  note?: string;
  market: string;
  selection: string;
  /** Calibrated-probability gate (TIER_THRESHOLD). */
  threshold: number;
  status: TierStatus;
  /** Stats for rows that would have qualified (calibrated ≥ threshold). */
  atGate: TierLiveStats;
  /** Context: every settled row for this market|selection, gated or not. */
  all: TierAllStats;
}

export interface LocksStatsResponse {
  generatedAt: string;
  window: {
    days: number;
    start: string;
    end: string;
    rowsScanned: number;
    capped: boolean;
  };
  minSampleSize: number;
  tiers: LocksTier[];
  totals: {
    /** Sum of decided at-gate settlements across live-validated tiers. */
    liveSettledAtGate: number;
    /** Best at-gate hit rate among live tiers with sufficient sample. */
    bestLiveHitRate: number | null;
    liveTiers: number;
  };
}

interface Row {
  fixture_id: string;
  market: string | null;
  selection: string | null;
  model_probability: number | null;
  result: string | null;
  settled_at: string | null;
}

function tierStatus(tier: QualifiedTier): TierStatus {
  if (TIER_SUSPENDED.has(tier)) return "suspended";
  if (LIVE_VALIDATED_TIERS.includes(tier)) return "live";
  return "backtest";
}

function emptyLive(): TierLiveStats {
  return { settled: 0, hits: 0, void: 0, hitRate: null, sufficient: false };
}
function emptyAll(): TierAllStats {
  return { settled: 0, hits: 0, hitRate: null };
}

function rate(hits: number, settled: number): number | null {
  if (settled < LOCKS_MIN_SAMPLE) return null;
  return Math.round((hits / settled) * 1000) / 10;
}

/**
 * SQL-side market filter — a SUPERSET of the tier markets. Final
 * filtering happens in JS via canonicalMarket + normalizeSelection +
 * tierFor, so exotic spellings that still canonicalize are kept only
 * if they match one of these ilike patterns; canonical spellings that
 * don't match simply never reach the selector either.
 */
const MARKET_OR_FILTER = [
  "market.ilike.ou",
  "market.ilike.over_under",
  "market.ilike.totals",
  "market.ilike.total_goals",
  "market.ilike.homegoals",
  "market.ilike.home_goals",
  "market.ilike.awaygoals",
  "market.ilike.away_goals",
  "market.ilike.awaycleansheet",
  "market.ilike.away_clean_sheet",
  "market.ilike.awaywintoni" + "l",
  "market.ilike.away_win_to_nil",
  "market.ilike.away_wtn",
  "market.ilike.dc",
  "market.ilike.double_chance",
  "market.ilike.dnb",
  "market.ilike.draw_no_bet",
].join(",");

export async function getLocksStats(): Promise<LocksStatsResponse> {
  const now = new Date();
  const windowStart = new Date(now.getTime() - WINDOW_DAYS * 86400000);

  // Load DB-fitted calibration champions so the at-gate test matches
  // what the live pick selector would have used. Never throws.
  await primeCalibrationOverrides();

  // Paginate settled rows in tier-relevant markets (PostgREST caps
  // at 1000/request).
  const rows: Row[] = [];
  let capped = false;
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const to = Math.min(from + PAGE_SIZE - 1, MAX_ROWS - 1);
    const { data, error } = await supabaseAdmin
      .from("predictions")
      .select("fixture_id, market, selection, model_probability, result, settled_at")
      .in("result", ["correct", "wrong", "void"])
      .gte("settled_at", windowStart.toISOString())
      .or(MARKET_OR_FILTER)
      .order("settled_at", { ascending: false })
      .range(from, to);
    if (error) throw new Error(`locks-stats query failed: ${error.message}`);
    const batch = (data || []) as Row[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    if (from + PAGE_SIZE >= MAX_ROWS) capped = true;
  }

  // ── Aggregate per tier ──────────────────────────────────────────────
  const acc = new Map<
    QualifiedTier,
    {
      atGate: TierLiveStats;
      allDecided: number;
      allHits: number;
    }
  >();
  for (const t of QUALIFIED_TIERS) {
    acc.set(t, { atGate: emptyLive(), allDecided: 0, allHits: 0 });
  }

  for (const r of rows) {
    const prob = Number(r.model_probability);
    if (!Number.isFinite(prob) || prob <= 0 || prob >= 1) continue;
    if (!r.market || !r.selection) continue;

    const market = canonicalMarket(r.market);
    const sel = normalizeSelection(market, r.selection);
    const tier = tierFor(market, sel);
    if (!tier || !sel) continue;

    const a = acc.get(tier)!;
    const isHit = r.result === "correct";
    const isVoid = r.result === "void";

    // Context stats: every settled row for this market|selection.
    if (!isVoid) {
      a.allDecided++;
      if (isHit) a.allHits++;
    }

    // At-gate stats: only rows that would have qualified as picks —
    // same calibration-then-threshold order as selectQualifiedPicks.
    const calibrated = calibrateProbability(market, prob, r.selection);
    if (calibrated < TIER_THRESHOLD[tier]) continue;

    if (isVoid) {
      a.atGate.void++;
      continue;
    }
    a.atGate.settled++;
    if (isHit) a.atGate.hits++;
  }

  const tiers: LocksTier[] = QUALIFIED_TIERS.map((t) => {
    const a = acc.get(t)!;
    const info = TIER_INFO[t];
    return {
      tier: t,
      label: info.label,
      rule: info.rule,
      historicalHitRate: info.historicalHitRate,
      note: info.note,
      market: TIER_TARGET[t].market,
      selection: TIER_TARGET[t].selection,
      threshold: TIER_THRESHOLD[t],
      status: tierStatus(t),
      atGate: {
        ...a.atGate,
        hitRate: rate(a.atGate.hits, a.atGate.settled),
        sufficient: a.atGate.settled >= LOCKS_MIN_SAMPLE,
      },
      all: {
        settled: a.allDecided,
        hits: a.allHits,
        hitRate:
          a.allDecided >= LOCKS_MIN_SAMPLE
            ? Math.round((a.allHits / a.allDecided) * 1000) / 10
            : null,
      },
    };
  });

  const live = tiers.filter((t) => t.status === "live");
  const liveRates = live
    .map((t) => t.atGate.hitRate)
    .filter((r): r is number => r !== null);

  return {
    generatedAt: now.toISOString(),
    window: {
      days: WINDOW_DAYS,
      start: windowStart.toISOString(),
      end: now.toISOString(),
      rowsScanned: rows.length,
      capped,
    },
    minSampleSize: LOCKS_MIN_SAMPLE,
    tiers,
    totals: {
      liveSettledAtGate: live.reduce((s, t) => s + t.atGate.settled, 0),
      bestLiveHitRate: liveRates.length ? Math.max(...liveRates) : null,
      liveTiers: live.length,
    },
  };
}
