import {
  detectMapDivergence,
  DIVERGENCE_MIN_SAMPLES,
  DIVERGENCE_THRESHOLD,
} from "./calibration-refit";
import type { CalibrationMap } from "./calibration";

/** Flat map: every raw prob calibrates to `value`. */
function flatMap(value: number): CalibrationMap {
  return { points: [{ p: 0, calibrated: value }, { p: 1, calibrated: value }] };
}

/** n rows all predicting `p`, `hits` of them correct (y=1). */
function rows(n: number, p: number, hits: number) {
  const out: Array<{ p: number; y: number }> = [];
  for (let i = 0; i < n; i++) out.push({ p, y: i < hits ? 1 : 0 });
  return out;
}

describe("detectMapDivergence", () => {
  it("returns null without an incumbent map", () => {
    expect(detectMapDivergence("x", rows(100, 0.8, 90), undefined)).toBeNull();
  });

  it("returns null below the minimum sample size", () => {
    const map = flatMap(0.9);
    const rs = rows(DIVERGENCE_MIN_SAMPLES - 1, 0.8, 10); // huge gap, tiny n
    expect(detectMapDivergence("k", rs, map)).toBeNull();
  });

  it("returns null when live accuracy matches the map claim", () => {
    const map = flatMap(0.8);
    // 80% hit rate vs 0.8 expected → divergence 0
    const rs = rows(50, 0.7, 40);
    expect(detectMapDivergence("k", rs, map)).toBeNull();
  });

  it("returns null when divergence is within threshold", () => {
    const map = flatMap(0.8);
    // 90% vs 0.8 → +0.10 < 0.15 threshold
    const rs = rows(50, 0.7, 45);
    expect(detectMapDivergence("k", rs, map)).toBeNull();
  });

  it("flags over-confident maps (live accuracy far below claim)", () => {
    const map = flatMap(0.9);
    // live 60% vs expected 90% → -0.30 divergence
    const rs = rows(50, 0.85, 30);
    const d = detectMapDivergence("dnb|home", rs, map);
    expect(d).not.toBeNull();
    expect(d!.mapKey).toBe("dnb|home");
    expect(d!.sampleSize).toBe(50);
    expect(d!.expectedAccuracy).toBeCloseTo(0.9, 5);
    expect(d!.actualAccuracy).toBeCloseTo(0.6, 5);
    expect(d!.divergence).toBeCloseTo(-0.3, 5);
  });

  it("flags under-confident maps (live accuracy far above claim)", () => {
    const map = flatMap(0.6);
    // live 85% vs expected 60% → +0.25 divergence
    const rs = rows(40, 0.5, 34);
    const d = detectMapDivergence("ou|over", rs, map);
    expect(d).not.toBeNull();
    expect(d!.divergence).toBeCloseTo(0.25, 5);
  });

  it("respects custom thresholds", () => {
    const map = flatMap(0.8);
    const rs = rows(50, 0.7, 45); // +0.10 — inside default, outside custom 0.05
    expect(detectMapDivergence("k", rs, map, { threshold: 0.05 })).not.toBeNull();
    expect(detectMapDivergence("k", rs, map, { threshold: 0.2 })).toBeNull();
  });

  it("uses interpolated map values, not just endpoints", () => {
    // Two-point ramp: p=0 → 0.5, p=1 → 0.9. Rows at p=0.5 → 0.7 expected.
    const map: CalibrationMap = {
      points: [
        { p: 0, calibrated: 0.5 },
        { p: 1, calibrated: 0.9 },
      ],
    };
    const rs = rows(40, 0.5, 20); // 50% live vs 70% expected → -0.20
    const d = detectMapDivergence("k", rs, map, { threshold: DIVERGENCE_THRESHOLD });
    expect(d).not.toBeNull();
    expect(d!.expectedAccuracy).toBeCloseTo(0.7, 5);
  });
});
