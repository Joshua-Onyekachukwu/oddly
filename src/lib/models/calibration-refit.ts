/**
 * Calibration map refit — fits per-market calibration curves from
 * settled production predictions and versions them into
 * `calibration_map_versions` (champion/challenger, same pattern as
 * league_draw_calibration).
 *
 * Design notes:
 *  - `predictions.model_probability` stores the RAW (pre-calibration)
 *    probability, so fitting maps raw→actual win-rate is correct.
 *  - result ∈ {correct, wrong} only: "void" rows are pushes (DNB draws,
 *    abandoned fixtures) and must not count as losses.
 *  - Bucket win-rates are shrunk toward the INCUMBENT map (DB champion
 *    if present, else the built-in CALIBRATION_MAPS constant) so small
 *    live samples adjust rather than overwrite the 27K-match replay fit.
 *  - A fitted map only becomes champion if its log-loss on the settled
 *    set strictly beats the incumbent's — otherwise it's recorded as
 *    'rejected' for audit.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { canonicalMarket } from "../rollover/engine";
import {
  CALIBRATION_MAPS,
  calibrationSelection,
  type CalibrationMap,
  type CalibrationPoint,
} from "./calibration";

// ─── Tunables ─────────────────────────────────────────────────────────

/** Minimum decided settlements before a map is fit at all. */
export const MIN_TOTAL_SAMPLES = 150;
/** Minimum settlements inside one probability bucket to trust it alone. */
export const MIN_BUCKET_SAMPLES = 25;
/** Pseudo-count pulling bucket rates toward the incumbent map. */
export const PRIOR_STRENGTH = 30;
/** Bucket width for raw-probability binning. */
export const BUCKET_WIDTH = 0.05;
/** How far back to look for settled predictions. */
export const FIT_WINDOW_DAYS = 365;

// ─── Types ────────────────────────────────────────────────────────────

export interface SettledPredictionRow {
  market: string | null;
  selection: string | null;
  model_probability: number | null;
  result: string | null;
}

export interface FitResult {
  mapKey: string;
  sampleSize: number;
  points: CalibrationPoint[];
  logLoss: number;
  brier: number;
  baselineLogLoss: number | null;
  baselineBrier: number | null;
  promoted: boolean;
  reason: string;
}

// ─── Key resolution ───────────────────────────────────────────────────

/**
 * Resolve a prediction row to its calibration map key — identical
 * resolution to calibrateProbability: "<market>|<selection>" for
 * selection-dependent markets, "<market>" otherwise.
 */
export function calibrationKeyFor(
  market: string | null | undefined,
  selection: string | null | undefined
): string | null {
  const m = canonicalMarket(market || "");
  if (!m) return null;
  const sel = calibrationSelection(m, selection || undefined);
  if (sel) return `${m}|${sel}`;
  // Only market-level maps exist for non-selection markets (1x2).
  return CALIBRATION_MAPS[m] ? m : null;
}

// ─── Metrics ──────────────────────────────────────────────────────────

function evalMap(map: CalibrationMap, p: number): number {
  const pts = map.points;
  if (!pts.length) return p;
  if (p <= pts[0].p) return pts[0].calibrated;
  if (p >= pts[pts.length - 1].p) return pts[pts.length - 1].calibrated;
  for (let i = 1; i < pts.length; i++) {
    if (p <= pts[i].p) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = (b.p - a.p) === 0 ? 0 : (p - a.p) / (b.p - a.p);
      return a.calibrated + t * (b.calibrated - a.calibrated);
    }
  }
  return pts[pts.length - 1].calibrated;
}

function logLossAndBrier(
  map: CalibrationMap | undefined,
  rows: Array<{ p: number; y: number }>
): { logLoss: number; brier: number } {
  let ll = 0;
  let brier = 0;
  for (const r of rows) {
    const q = map ? Math.min(0.999, Math.max(0.001, evalMap(map, r.p))) : r.p;
    ll += -(r.y * Math.log(q) + (1 - r.y) * Math.log(1 - q));
    brier += (q - r.y) * (q - r.y);
  }
  const n = Math.max(1, rows.length);
  return { logLoss: ll / n, brier: brier / n };
}

// ─── Fitting ──────────────────────────────────────────────────────────

interface Bucket {
  p: number; // midpoint of raw-prob range
  n: number;
  wins: number;
}

/**
 * Fit a calibration map for one key from settled rows
 * ({p: raw prob, y: 1|0}). Returns null when data is insufficient.
 *
 * Steps: fixed-width buckets → merge sparse buckets → shrink each
 * bucket rate toward the incumbent map → pool-adjacent-violators for
 * monotonicity → emit control points at bucket midpoints.
 */
export function fitMapForRows(
  rows: Array<{ p: number; y: number }>,
  incumbent: CalibrationMap | undefined,
  opts?: { minTotal?: number; minBucket?: number; priorStrength?: number }
): { points: CalibrationPoint[]; logLoss: number; brier: number } | null {
  const minTotal = opts?.minTotal ?? MIN_TOTAL_SAMPLES;
  const minBucket = opts?.minBucket ?? MIN_BUCKET_SAMPLES;
  const priorK = opts?.priorStrength ?? PRIOR_STRENGTH;

  if (rows.length < minTotal) return null;

  // 1. Fixed-width buckets over the observed probability range.
  const buckets = new Map<number, Bucket>();
  for (const r of rows) {
    const idx = Math.floor(r.p / BUCKET_WIDTH);
    const key = idx * BUCKET_WIDTH + BUCKET_WIDTH / 2;
    const b = buckets.get(key) ?? { p: key, n: 0, wins: 0 };
    b.n++;
    b.wins += r.y;
    buckets.set(key, b);
  }
  let bs = [...buckets.values()].sort((a, b) => a.p - b.p);

  // 2. Merge buckets that are too small into neighbours (prefer the
  //    smaller neighbour; ties go left). Repeat until all ≥ minBucket
  //    or only one bucket remains.
  while (bs.length > 1) {
    const smallIdx = bs.findIndex((b) => b.n < minBucket);
    if (smallIdx === -1) break;
    const left = bs[smallIdx - 1];
    const right = bs[smallIdx + 1];
    if (left && (!right || left.n <= right.n)) {
      left.n += bs[smallIdx].n;
      left.wins += bs[smallIdx].wins;
      left.p = (left.p * (left.n - bs[smallIdx].n) + bs[smallIdx].p * bs[smallIdx].n) / left.n;
      bs.splice(smallIdx, 1);
    } else if (right) {
      right.n += bs[smallIdx].n;
      right.wins += bs[smallIdx].wins;
      right.p = (right.p * (right.n - bs[smallIdx].n) + bs[smallIdx].p * bs[smallIdx].n) / right.n;
      bs.splice(smallIdx, 1);
    } else break;
  }
  if (bs.length < 3) return null; // need at least 3 control points

  // 3. Shrunk rate per bucket: empirical wins blended with the
  //    incumbent map evaluated at the bucket midpoint.
  const pts: CalibrationPoint[] = bs.map((b) => {
    const prior = incumbent ? evalMap(incumbent, b.p) : 0.5;
    const rate = (b.wins + priorK * prior) / (b.n + priorK);
    return { p: round3(b.p), calibrated: clamp(round3(rate), 0.01, 0.99) };
  });

  // 4. Isotonic (non-decreasing) via pool-adjacent-violators on the
  //    shrunk rates weighted by bucket n.
  const iso = pava(pts.map((pt, i) => ({ v: pt.calibrated, w: bs[i].n })));
  const points = pts.map((pt, i) => ({ ...pt, calibrated: iso[i] }));

  // 5. Metrics of the fitted map on every row.
  const fittedMap: CalibrationMap = { points };
  const { logLoss, brier } = logLossAndBrier(fittedMap, rows);
  return { points, logLoss, brier };
}

/** Pool-adjacent-violators for a non-decreasing fit (weighted). */
function pava(values: Array<{ v: number; w: number }>): number[] {
  const blocks: Array<{ sum: number; w: number; count: number }> = [];
  for (const { v, w } of values) {
    blocks.push({ sum: v * w, w, count: 1 });
    while (blocks.length >= 2) {
      const a = blocks[blocks.length - 2];
      const b = blocks[blocks.length - 1];
      if (a.sum / a.w <= b.sum / b.w) break;
      blocks.splice(blocks.length - 2, 2, {
        sum: a.sum + b.sum,
        w: a.w + b.w,
        count: a.count + b.count,
      });
    }
  }
  const out: number[] = [];
  for (const b of blocks) {
    const mean = b.sum / b.w;
    for (let i = 0; i < b.count; i++) out.push(mean);
  }
  return out;
}

// ─── DB orchestration ─────────────────────────────────────────────────

export interface RefitReport {
  windowDays: number;
  settledRowsScanned: number;
  keysEvaluated: number;
  keysPromoted: number;
  keysRejected: number;
  keysSkipped: number;
  results: FitResult[];
}

/**
 * Pull settled predictions, group by calibration key, fit maps, and
 * version the results into calibration_map_versions.
 */
export async function runCalibrationRefit(
  supabase: SupabaseClient,
  opts?: { windowDays?: number; dryRun?: boolean }
): Promise<RefitReport> {
  const windowDays = opts?.windowDays ?? FIT_WINDOW_DAYS;
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

  // Page through all settled predictions (PostgREST 1000-row cap).
  const rows: SettledPredictionRow[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("predictions")
      .select("market, selection, model_probability, result")
      .in("result", ["correct", "wrong"])
      .gte("settled_at", since)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`predictions fetch failed: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...(data as SettledPredictionRow[]));
    if (data.length < PAGE) break;
  }

  // Group by calibration key.
  const groups = new Map<string, Array<{ p: number; y: number }>>();
  for (const r of rows) {
    const key = calibrationKeyFor(r.market, r.selection);
    const p = Number(r.model_probability);
    if (!key || !Number.isFinite(p) || p <= 0 || p >= 1) continue;
    const y = r.result === "correct" ? 1 : 0;
    const g = groups.get(key) ?? [];
    g.push({ p, y });
    groups.set(key, g);
  }

  // Load incumbent champions from DB.
  const { data: champions } = await supabase
    .from("calibration_map_versions")
    .select("map_key, map_points")
    .eq("status", "champion");
  const dbChampions = new Map<string, CalibrationMap>();
  for (const c of champions || []) {
    const pts = (c.map_points as CalibrationPoint[] | null) ?? [];
    if (pts.length >= 2) {
      dbChampions.set(c.map_key, {
        points: [...pts].sort((a, b) => a.p - b.p),
      });
    }
  }

  const report: RefitReport = {
    windowDays,
    settledRowsScanned: rows.length,
    keysEvaluated: 0,
    keysPromoted: 0,
    keysRejected: 0,
    keysSkipped: 0,
    results: [],
  };

  for (const [key, groupRows] of groups) {
    report.keysEvaluated++;
    const incumbent = dbChampions.get(key) ?? CALIBRATION_MAPS[key];

    const fit = fitMapForRows(groupRows, incumbent);
    if (!fit) {
      report.keysSkipped++;
      report.results.push({
        mapKey: key,
        sampleSize: groupRows.length,
        points: [],
        logLoss: NaN,
        brier: NaN,
        baselineLogLoss: incumbent
          ? logLossAndBrier(incumbent, groupRows).logLoss
          : null,
        baselineBrier: incumbent
          ? logLossAndBrier(incumbent, groupRows).brier
          : null,
        promoted: false,
        reason: `insufficient samples (${groupRows.length} < ${MIN_TOTAL_SAMPLES})`,
      });
      continue;
    }

    // Score incumbent on the same rows for comparison.
    const base = incumbent
      ? logLossAndBrier(incumbent, groupRows)
      : { logLoss: NaN, brier: NaN };

    const beatsIncumbent =
      !Number.isFinite(base.logLoss) || fit.logLoss < base.logLoss - 1e-4;
    const promoted = beatsIncumbent;

    const result: FitResult = {
      mapKey: key,
      sampleSize: groupRows.length,
      points: fit.points,
      logLoss: fit.logLoss,
      brier: fit.brier,
      baselineLogLoss: Number.isFinite(base.logLoss) ? base.logLoss : null,
      baselineBrier: Number.isFinite(base.brier) ? base.brier : null,
      promoted,
      reason: promoted
        ? `promoted (logLoss ${fit.logLoss.toFixed(4)} < ${base.logLoss.toFixed(4)})`
        : `rejected (logLoss ${fit.logLoss.toFixed(4)} >= ${base.logLoss.toFixed(4)})`,
    };
    report.results.push(result);

    if (opts?.dryRun) continue;

    if (promoted) {
      // Retire existing champion for this key, then insert the new one.
      await supabase
        .from("calibration_map_versions")
        .update({ status: "retired" })
        .eq("map_key", key)
        .eq("status", "champion");
      const { error } = await supabase.from("calibration_map_versions").insert({
        map_key: key,
        map_points: fit.points,
        sample_size: groupRows.length,
        log_loss: fit.logLoss,
        brier: fit.brier,
        baseline_log_loss: Number.isFinite(base.logLoss) ? base.logLoss : null,
        baseline_brier: Number.isFinite(base.brier) ? base.brier : null,
        status: "champion",
        fit_window: {
          from: since,
          to: new Date().toISOString(),
          settledCount: rows.length,
        },
        notes: result.reason,
      });
      if (error) {
        result.reason += ` | insert failed: ${error.message}`;
        report.keysRejected++;
      } else {
        report.keysPromoted++;
      }
    } else {
      // Audit trail for rejected fits — one row per run per key.
      await supabase.from("calibration_map_versions").insert({
        map_key: key,
        map_points: fit.points,
        sample_size: groupRows.length,
        log_loss: fit.logLoss,
        brier: fit.brier,
        baseline_log_loss: Number.isFinite(base.logLoss) ? base.logLoss : null,
        baseline_brier: Number.isFinite(base.brier) ? base.brier : null,
        status: "rejected",
        fit_window: { from: since, to: new Date().toISOString() },
        notes: result.reason,
      });
      report.keysRejected++;
    }
  }

  return report;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Convenience: build an admin client from env (cron route helper). */
export function adminClient(): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "",
    process.env.SUPABASE_SERVICE_ROLE_KEY || ""
  );
}
