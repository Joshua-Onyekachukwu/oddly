/**
 * Per-market probability calibration layer.
 *
 * The ensemble's raw `model_probability` is NOT uniformly calibrated
 * across markets. A walk-forward replay over 27,314 fixtures
 * (data/eval/replay-1x2-records.json, generated 2026-11-27 — see
 * scripts/measure-calibration.js) showed:
 *
 *   - 1X2:        well calibrated (claimed 70–80% → ~76–81% actual)
 *   - DC / DNB:   derived from the same 1X2 probabilities; moderately
 *                 calibrated once derived correctly (DC = h+d / d+a /
 *                 h+a; DNB = home/away prob, draw = push/void)
 *   - BTTS / O/U: barely better than a coin flip at high confidence
 *                 (claimed 60–90% → ~51–60% actual). These markets must
 *                 not feed high-confidence tickets.
 *
 * This module maps a raw model probability to an estimated TRUE win
 * probability via piecewise-linear control points fitted on the replay
 * buckets. It is pure, dependency-free and deterministic.
 *
 * Design for the future: CALIBRATION_MAPS is plain data — the learn
 * cron / settled-prediction job can re-fit and replace the table later
 * without touching call sites. Keys are "<canonicalMarket>|<selection>"
 * or "<canonicalMarket>" for selection-agnostic markets.
 */

import { canonicalMarket } from "../rollover/engine";

/** One control point: raw model prob p → calibrated (true) prob. */
export interface CalibrationPoint {
  /** Raw model probability (0..1). */
  p: number;
  /** Calibrated probability (0..1). */
  calibrated: number;
}

/** Piecewise-linear calibration curve for one market(+selection). */
export interface CalibrationMap {
  /** Sorted ascending by p; output is linearly interpolated between points. */
  points: CalibrationPoint[];
}

const pt = (p: number, calibrated: number): CalibrationPoint => ({ p, calibrated });

/**
 * Fitted calibration tables.
 *
 * Source: walk-forward replay, 27,314 matches,
 * data/eval/replay-1x2-records.json (generatedAt 2026-11-27T11:49:45Z),
 * measured with scripts/measure-calibration.js (0.05-wide prob buckets,
 * win-rate among hits; DNB measured among decided fixtures only —
 * draws are pushes). Values below are bucket win-rates at bucket
 * midpoints, lightly smoothed for monotonicity. Replace this table
 * when settled production data accumulates.
 */
export const CALIBRATION_MAPS: Record<string, CalibrationMap> = {
  // ── 1X2 (pooled home/draw/away; well calibrated, mild shrink) ──────
  // measured: 0.33→31.5% 0.42→36.6% 0.47→45.6% 0.52→50.6% 0.57→53.6%
  //           0.63→58.6% 0.68→69.1% 0.73→75.6% 0.78→81.0%
  "1x2": {
    points: [
      pt(0.3, 0.31), pt(0.4, 0.35), pt(0.47, 0.45), pt(0.52, 0.51),
      pt(0.57, 0.54), pt(0.63, 0.59), pt(0.68, 0.68), pt(0.73, 0.75),
      pt(0.8, 0.81), pt(0.9, 0.87), pt(0.97, 0.93),
    ],
  },

  // ── Double Chance (derived: 1x = h+d, x2 = d+a, 12 = h+a) ──────────
  // dc_1x measured: 0.47→56.2% 0.52→58.7% 0.57→65.2% 0.63→69.7%
  //                 0.68→71.7% 0.73→72.1% 0.78→76.9% 0.83→80.9% 0.88→83.7%
  "dc|1x": {
    points: [
      pt(0.35, 0.45), pt(0.42, 0.53), pt(0.47, 0.56), pt(0.52, 0.59),
      pt(0.57, 0.65), pt(0.63, 0.7), pt(0.68, 0.72), pt(0.73, 0.725),
      pt(0.78, 0.77), pt(0.83, 0.81), pt(0.88, 0.84), pt(0.95, 0.87),
    ],
  },
  // dc_x2 measured: 0.47→39.9% 0.52→48.3% 0.57→48.8% 0.63→53.1%
  //                 0.68→56.6% 0.73→59.8% 0.78→65.0% 0.83→67.5% 0.88→71.1%
  "dc|x2": {
    points: [
      pt(0.35, 0.36), pt(0.42, 0.41), pt(0.47, 0.4), pt(0.52, 0.48),
      pt(0.57, 0.49), pt(0.63, 0.53), pt(0.68, 0.57), pt(0.73, 0.6),
      pt(0.78, 0.65), pt(0.83, 0.68), pt(0.88, 0.71), pt(0.95, 0.78),
    ],
  },
  // dc_12 (no draw) measured: 0.57→71.6% 0.63→72.4% 0.68→73.3%
  //                          0.73→75.0% 0.78→81.9% 0.85→88.7%
  "dc|12": {
    points: [
      pt(0.45, 0.55), pt(0.52, 0.6), pt(0.57, 0.72), pt(0.63, 0.73),
      pt(0.68, 0.74), pt(0.73, 0.76), pt(0.78, 0.82), pt(0.85, 0.89),
      pt(0.92, 0.92),
    ],
  },

  // ── Draw No Bet (home/away prob; draw = push — win-rate measured
  //    among DECIDED fixtures only) ────────────────────────────────────
  // dnb_home measured: 0.33→59.8% 0.38→63.8% 0.42→69.2% 0.47→69.2%
  //                    0.52→77.7% 0.57→76.9% 0.63→81.8% 0.68→82.8%
  //                    0.73→90.4% 0.78→89.8%
  "dnb|home": {
    points: [
      pt(0.3, 0.57), pt(0.35, 0.6), pt(0.4, 0.65), pt(0.45, 0.69),
      pt(0.5, 0.73), pt(0.55, 0.77), pt(0.6, 0.8), pt(0.65, 0.82),
      pt(0.7, 0.86), pt(0.75, 0.89), pt(0.8, 0.91),
    ],
  },
  // dnb_away measured: 0.33→38.8% 0.38→41.8% 0.42→48.3% 0.47→55.1%
  //                    0.52→59.3% 0.57→66.8% 0.63→73.8% 0.68→85.1%(n=134)
  "dnb|away": {
    points: [
      pt(0.3, 0.36), pt(0.35, 0.4), pt(0.4, 0.45), pt(0.45, 0.52),
      pt(0.5, 0.57), pt(0.55, 0.63), pt(0.6, 0.7), pt(0.65, 0.78),
      pt(0.7, 0.82), pt(0.8, 0.88),
    ],
  },

  // ── BTTS (poorly calibrated — compresses toward ~0.45–0.62) ────────
  // btts_yes measured: ~0.51–0.53 across 0.3–0.7, 0.55–0.58 at 0.7–0.9,
  //                    ~0.64 at 0.95+
  "btts|yes": {
    points: [
      pt(0.3, 0.51), pt(0.45, 0.53), pt(0.55, 0.54), pt(0.65, 0.55),
      pt(0.75, 0.57), pt(0.85, 0.59), pt(0.95, 0.62), pt(1.0, 0.63),
    ],
  },
  // btts_no measured: ~0.44–0.50 across the whole range
  "btts|no": {
    points: [
      pt(0.3, 0.45), pt(0.45, 0.47), pt(0.55, 0.48), pt(0.65, 0.49),
      pt(0.75, 0.5), pt(0.85, 0.51), pt(0.95, 0.52), pt(1.0, 0.53),
    ],
  },

  // ── O/U 2.5-style totals (poorly calibrated — compresses) ──────────
  // ou_over measured: 0.42→49.7% 0.52→50.3% 0.57→52.5% 0.63→56.2%
  "ou|over": {
    points: [
      pt(0.3, 0.45), pt(0.45, 0.5), pt(0.55, 0.52), pt(0.65, 0.56),
      pt(0.8, 0.57), pt(0.95, 0.58), pt(1.0, 0.59),
    ],
  },
  // ou_under measured: ~0.44–0.56, no reliable signal above ~0.55
  "ou|under": {
    points: [
      pt(0.3, 0.44), pt(0.45, 0.49), pt(0.55, 0.52), pt(0.65, 0.54),
      pt(0.8, 0.55), pt(0.95, 0.56), pt(1.0, 0.57),
    ],
  },
};

/** Normalize a selection string to the calibration key suffix. */
export function calibrationSelection(market: string, selection?: string): string | null {
  const s = (selection || "").toLowerCase().trim().replace(/[\s\-]+/g, "_");
  if (!s) return null;
  switch (market) {
    case "ou":
    case "homegoals":
    case "awaygoals":
      // Team-total lines share the O/U calibration shape — live settled
      // data shows raw probs badly overconfident at the top end, so
      // these keys ("homegoals|over" etc.) are fitted by the weekly
      // refit-calibration cron like ou|over/ou|under.
      if (s.startsWith("over")) return "over";
      if (s.startsWith("under")) return "under";
      return null;
    case "dc":
      if (["1x", "1_x", "home_draw", "home_or_draw"].includes(s)) return "1x";
      if (["x2", "x_2", "draw_away", "draw_or_away"].includes(s)) return "x2";
      if (["12", "1_2", "home_away", "home_or_away"].includes(s)) return "12";
      return null;
    case "dnb":
      if (["home", "1"].includes(s)) return "home";
      if (["away", "2"].includes(s)) return "away";
      return null;
    case "btts":
      if (s === "yes") return "yes";
      if (s === "no") return "no";
      return null;
    default:
      return null;
  }
}

/** Evaluate one piecewise-linear map; clamps outside the point range. */
function evalMap(map: CalibrationMap, p: number): number {
  const pts = map.points;
  if (pts.length === 0) return p;
  if (p <= pts[0].p) return pts[0].calibrated;
  if (p >= pts[pts.length - 1].p) return pts[pts.length - 1].calibrated;
  for (let i = 1; i < pts.length; i++) {
    if (p <= pts[i].p) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = (p - a.p) / (b.p - a.p);
      return a.calibrated + t * (b.calibrated - a.calibrated);
    }
  }
  return pts[pts.length - 1].calibrated;
}

/**
 * Calibrate a raw model probability for a market/selection.
 *
 * Resolution order:
 *   1. "<market>|<selection>" exact map (dc/dnb/btts/ou are
 *      selection-dependent)
 *   2. "<market>" market-level map (1x2)
 *   3. for selection-dependent markets with an unrecognized selection:
 *      the CONSERVATIVE minimum across that market's selection maps
 *   4. identity (unknown market — no evidence to adjust)
 *
 * Output is clamped to [0.01, 0.99]. Non-finite input returns NaN-safe
 * passthrough (callers validate probability sanity separately).
 */
export function calibrateProbability(
  market: string,
  p: number,
  selection?: string
): number {
  if (!Number.isFinite(p)) return p;
  const m = canonicalMarket(market);
  const sel = calibrationSelection(m, selection);

  if (sel) {
    const exact = lookupMap(`${m}|${sel}`);
    if (exact) return clamp01(evalMap(exact, p));
  }

  const marketLevel = lookupMap(m);
  if (marketLevel) return clamp01(evalMap(marketLevel, p));

  // Selection-dependent market but selection missing/unrecognized:
  // take the minimum calibrated output across its selection maps —
  // under-confidence is the safe direction for ticket gating.
  const prefix = `${m}|`;
  const variants = [...new Set([
    ...Object.keys(CALIBRATION_MAPS),
    ...Object.keys(overrideMaps ?? {}),
  ])].filter((k: string) => k.startsWith(prefix));
  if (variants.length > 0) {
    return clamp01(
      Math.min(
        ...variants.map((k) => {
          const map = lookupMap(k);
          return map ? evalMap(map, p) : p;
        })
      )
    );
  }

  return clamp01(p);
}

function clamp01(v: number): number {
  return Math.min(0.99, Math.max(0.01, v));
}

/** List of calibration table keys — for diagnostics/tests. */
export function calibrationKeys(): string[] {
  return Object.keys(CALIBRATION_MAPS).sort();
}

// ─── Runtime overrides (fitted on settled production data) ────────────
//
// /api/v1/cron/refit-calibration periodically fits new maps from settled
// predictions and stores the champion per map_key in the
// `calibration_map_versions` table. Because calibrateProbability is
// synchronous, routes that use it call primeCalibrationOverrides()
// first; it loads champions into this module-level cache (TTL below).
// Until primed — or if the table is empty/unreachable — the built-in
// CALIBRATION_MAPS constants above are used unchanged.

export interface CalibrationOverrideInfo {
  mapKey: string;
  sampleSize: number;
  fittedAt: string;
}

const OVERRIDE_TTL_MS = 15 * 60 * 1000;
let overrideMaps: Record<string, CalibrationMap> | null = null;
let overrideLoadedAt = 0;
let overrideLoadPromise: Promise<void> | null = null;
let lastOverrideError: string | null = null;

/** Diagnostics: which keys currently have DB-fitted overrides active. */
export function calibrationOverrideStatus(): {
  active: boolean;
  keys: CalibrationOverrideInfo[];
  loadedAt: string | null;
  error: string | null;
} {
  if (!overrideMaps) {
    return { active: false, keys: [], loadedAt: null, error: lastOverrideError };
  }
  return {
    active: true,
    keys: Object.entries(overrideMaps).map(([mapKey, map]) => ({
      mapKey,
      sampleSize: -1, // populated by prime; kept for shape stability
      fittedAt: new Date(overrideLoadedAt).toISOString(),
    })),
    loadedAt: new Date(overrideLoadedAt).toISOString(),
    error: lastOverrideError,
  };
}

/**
 * Load champion calibration maps from the DB into the sync cache.
 * Idempotent and TTL-throttled — safe to call on every request.
 * Never throws: on failure the built-in constants remain in effect.
 */
export async function primeCalibrationOverrides(): Promise<void> {
  if (
    overrideMaps &&
    Date.now() - overrideLoadedAt < OVERRIDE_TTL_MS
  ) {
    return;
  }
  if (overrideLoadPromise) return overrideLoadPromise;

  overrideLoadPromise = (async () => {
    try {
      const { createClient } = await import("@supabase/supabase-js");
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !key) {
        lastOverrideError = "missing supabase env";
        return;
      }
      const sb = createClient(url, key, {
        auth: { persistSession: false },
      });
      const { data, error } = await sb
        .from("calibration_map_versions")
        .select("map_key, map_points, sample_size, created_at")
        .eq("status", "champion");
      if (error) {
        lastOverrideError = error.message;
        return;
      }
      const maps: Record<string, CalibrationMap> = {};
      for (const row of data || []) {
        const points = Array.isArray(row.map_points)
          ? (row.map_points as CalibrationPoint[])
              .filter(
                (p) =>
                  p &&
                  Number.isFinite(p.p) &&
                  Number.isFinite(p.calibrated)
              )
              .sort((a, b) => a.p - b.p)
          : [];
        if (points.length >= 2) maps[row.map_key] = { points };
      }
      overrideMaps = maps;
      overrideLoadedAt = Date.now();
      lastOverrideError = null;
    } catch (e: any) {
      lastOverrideError = e?.message || String(e);
    } finally {
      overrideLoadPromise = null;
    }
  })();

  return overrideLoadPromise;
}

/** Test hook: clear cached overrides. */
export function resetCalibrationOverridesForTests(): void {
  overrideMaps = null;
  overrideLoadedAt = 0;
  overrideLoadPromise = null;
  lastOverrideError = null;
}

/**
 * The effective calibration tables currently in force — built-in
 * CALIBRATION_MAPS with any DB champion overrides merged on top.
 * Used by /api/v1/calibration-maps to ship the active maps to client
 * components (the module is isomorphic: no server-only imports).
 */
export function getEffectiveCalibrationMaps(): Record<string, CalibrationMap> {
  return { ...CALIBRATION_MAPS, ...(overrideMaps ?? {}) };
}

/**
 * Install externally supplied maps as the override layer. Used by client
 * components that received the active maps from /api/v1/calibration-maps
 * — passing the full effective map set is safe because lookup prefers
 * these entries and falls back to CALIBRATION_MAPS for any missing key.
 * Entries without ≥2 finite points are dropped. Never throws.
 */
export function installCalibrationMaps(
  maps: Record<string, CalibrationMap> | null | undefined
): void {
  if (!maps || typeof maps !== "object") return;
  const clean: Record<string, CalibrationMap> = {};
  for (const [key, map] of Object.entries(maps)) {
    const points = map?.points;
    if (
      Array.isArray(points) &&
      points.length >= 2 &&
      points.every(
        (p) => p && Number.isFinite(p.p) && Number.isFinite(p.calibrated)
      )
    ) {
      clean[key] = { points: [...points].sort((a, b) => a.p - b.p) };
    }
  }
  overrideMaps = clean;
  overrideLoadedAt = Date.now();
}

/** Lookup order: DB champion override → built-in constant → fallback. */
function lookupMap(key: string): CalibrationMap | undefined {
  return overrideMaps?.[key] ?? CALIBRATION_MAPS[key];
}
