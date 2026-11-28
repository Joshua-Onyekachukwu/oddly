#!/usr/bin/env node
/**
 * ODDLY — Experiment metrics library (pure functions, no I/O, no deps).
 *
 * Conventions (documented so numbers are comparable across experiments):
 *  - Multiclass Brier = mean over samples AND classes of (p_k - y_k)^2,
 *    i.e. sum-of-squares / K. Range [0,1]. Same convention as
 *    scripts/eval-dixon-coles.js `meanBrier` so DC/champion numbers line up.
 *  - Multiclass log loss = -mean log p_true, probabilities clamped to [eps, 1].
 *  - Binary metrics take {p, y} pairs with y in {0,1}.
 *  - Reliability buckets: `bins` equal-width bins over predicted probability;
 *    each bucket reports n, mean predicted prob, observed frequency, and the
 *    Wilson 95% CI of the observed frequency.
 *
 * Usage: const M = require("./metrics");  — see metrics.test.js for examples.
 */

"use strict";

const EPS = 1e-12;

function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }

function mean(xs) {
  if (!xs.length) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function std(xs) {
  const n = xs.length;
  if (n < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (n - 1));
}

function argmaxIdx(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}

/**
 * Multiclass evaluation for aligned arrays.
 * probsList: [[p0..pK-1], ...] (rows need not be perfectly normalized — we
 *            renormalize defensively, matching eval-dixon-coles semantics)
 * yIdxList:  [0..K-1, ...]
 * Returns {n, k, accuracy, ci95, brier, logloss, meanTopProb, pickDist,
 *          perClass:{precision,recall,f1,support}}.
 */
function evalMulticlass(probsList, yIdxList, opts = {}) {
  const n = Math.min(probsList.length, yIdxList.length);
  const K = probsList.length ? probsList[0].length : 0;
  let correct = 0, brierSum = 0, llSum = 0, topProbSum = 0;
  const pickDist = {};
  const cm = Array.from({ length: K }, () => new Array(K).fill(0)); // rows=true, cols=pred
  const support = new Array(K).fill(0);

  for (let i = 0; i < n; i++) {
    const raw = probsList[i];
    const tot = raw.reduce((s, p) => s + Math.max(p, 0), 0) || 1;
    const p = raw.map((v) => Math.max(v, 0) / tot);
    const yi = yIdxList[i];
    const pi = argmaxIdx(p);
    if (pi === yi) correct++;
    pickDist[pi] = (pickDist[pi] || 0) + 1;
    support[yi]++;
    cm[yi][pi]++;
    topProbSum += p[pi];
    let bs = 0;
    for (let k = 0; k < K; k++) {
      const y = k === yi ? 1 : 0;
      bs += (p[k] - y) * (p[k] - y);
    }
    brierSum += bs / K; // mean-per-class convention
    llSum += -Math.log(clamp(p[yi], EPS, 1));
  }

  // per-class precision / recall / F1 from confusion matrix
  const perClass = {};
  for (let k = 0; k < K; k++) {
    const tp = cm[k][k];
    const fp = cm.reduce((s, row, r) => s + (r !== k ? row[k] : 0), 0);
    const fn = cm[k].reduce((s, v, c) => s + (c !== k ? v : 0), 0);
    const prec = tp + fp ? tp / (tp + fp) : NaN;
    const rec = tp + fn ? tp / (tp + fn) : NaN;
    const f1 = prec + rec && !isNaN(prec) && !isNaN(rec) ? (2 * prec * rec) / (prec + rec) : NaN;
    perClass[k] = { precision: prec, recall: rec, f1, support: support[k] };
  }

  return {
    n,
    k: K,
    accuracy: n ? correct / n : NaN,
    ci95: n ? wilsonCI(correct, n) : [NaN, NaN],
    brier: n ? brierSum / n : NaN,
    logloss: n ? llSum / n : NaN,
    meanTopProb: n ? topProbSum / n : NaN,
    pickDist,
    perClass,
    _confusion: cm,
  };
}

/**
 * Binary evaluation for aligned {p,y} pairs.
 * Returns {n, accuracy, ci95, brier, logloss, meanP, actualRate}.
 * "accuracy" here = fraction of times p>=0.5 agrees with y (0.5-threshold acc).
 */
function evalBinary(pairs, opts = {}) {
  const n = pairs.length;
  const threshold = opts.threshold ?? 0.5;
  let correct = 0, brierSum = 0, llSum = 0, pSum = 0, ySum = 0;
  for (const { p, y } of pairs) {
    const pc = clamp(p, EPS, 1 - EPS);
    const pred = p >= threshold ? 1 : 0;
    if (pred === y) correct++;
    brierSum += (p - y) * (p - y);
    llSum += -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));
    pSum += p;
    ySum += y;
  }
  return {
    n,
    accuracy: n ? correct / n : NaN,
    ci95: n ? wilsonCI(correct, n) : [NaN, NaN],
    brier: n ? brierSum / n : NaN,
    logloss: n ? llSum / n : NaN,
    meanP: n ? pSum / n : NaN,
    actualRate: n ? ySum / n : NaN,
  };
}

/**
 * Reliability (calibration) buckets over {p,y} pairs.
 * bins equal-width bins on [0,1] (default 10). Returns array of
 * {lo,hi,n,meanPred,actual,ci95} sorted by lo; empty bins omitted.
 */
function reliabilityBuckets(pairs, bins = 10) {
  const acc = Array.from({ length: bins }, () => ({ n: 0, pSum: 0, ySum: 0 }));
  for (const { p, y } of pairs) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor(clamp(p, 0, 1 - 1e-12) * bins)));
    acc[b].n++;
    acc[b].pSum += p;
    acc[b].ySum += y;
  }
  const out = [];
  for (let b = 0; b < bins; b++) {
    const c = acc[b];
    if (!c.n) continue;
    const actual = c.ySum / c.n;
    out.push({
      lo: b / bins,
      hi: (b + 1) / bins,
      n: c.n,
      meanPred: c.pSum / c.n,
      actual: +actual.toFixed(4),
      gap: +(c.pSum / c.n - actual).toFixed(4),
      ci95: wilsonCI(Math.round(actual * c.n), c.n).map((x) => +x.toFixed(4)),
    });
  }
  return out;
}

/**
 * Wilson score interval for a binomial proportion.
 * correct/n → [lo, hi] at z=1.96 (95%).
 */
function wilsonCI(correct, n, z = 1.96) {
  if (!n) return [NaN, NaN];
  const p = correct / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/**
 * Deterministic percentile bootstrap CI for a statistic of an array.
 * statFn receives a resampled array (same length as input).
 * Returns [lo, hi]. Uses mulberry32 PRNG — reproducible, no deps.
 */
function bootstrapCI(values, statFn = mean, B = 1000, alpha = 0.05, seed = 12345) {
  const n = values.length;
  if (!n) return [NaN, NaN];
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const stats = new Array(B);
  const tmp = new Array(n);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n; i++) tmp[i] = values[(rand() * n) | 0];
    stats[b] = statFn(tmp);
  }
  stats.sort((a, b2) => a - b2);
  const lo = stats[Math.floor((alpha / 2) * B)];
  const hi = stats[Math.min(B - 1, Math.floor((1 - alpha / 2) * B))];
  return [lo, hi];
}

/**
 * Qualified-accuracy / probability-band analysis for argmax selections.
 * selections: [{prob (confidence of picked class), correct(0/1)}]
 * bands: e.g. [[0.4,0.5],[0.5,0.6],...,[0.8,1.0]] or custom edges array.
 * Returns per-band {lo,hi,n,accuracy,ci95,meanProb} plus threshold rows.
 */
function probabilityBands(selections, edges = [0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01]) {
  const bands = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const lo = edges[i], hi = edges[i + 1];
    const sel = selections.filter((s) => s.prob >= lo && s.prob < hi);
    if (!sel.length) { bands.push({ lo, hi: hi === 1.01 ? 1 : hi, n: 0 }); continue; }
    const c = sel.reduce((a, s) => a + s.correct, 0);
    bands.push({
      lo, hi: hi === 1.01 ? 1 : hi, n: sel.length,
      accuracy: c / sel.length,
      ci95: wilsonCI(c, sel.length).map((x) => +x.toFixed(4)),
      meanProb: +(sel.reduce((a, s) => a + s.prob, 0) / sel.length).toFixed(4),
    });
  }
  return bands;
}

/**
 * Threshold ("qualified") accuracy: for a set of thresholds, report
 * coverage (fraction of selections with prob >= t) and accuracy on that subset.
 */
function qualifiedAccuracy(selections, thresholds = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9]) {
  return thresholds.map((t) => {
    const sel = selections.filter((s) => s.prob >= t);
    if (!sel.length) return { threshold: t, n: 0, coverage: 0, accuracy: NaN };
    const c = sel.reduce((a, s) => a + s.correct, 0);
    return {
      threshold: t,
      n: sel.length,
      coverage: +(sel.length / selections.length).toFixed(4),
      accuracy: +(c / sel.length).toFixed(4),
      ci95: wilsonCI(c, sel.length).map((x) => +x.toFixed(4)),
    };
  });
}

module.exports = {
  EPS, clamp, mean, std, argmaxIdx,
  evalMulticlass, evalBinary,
  reliabilityBuckets, wilsonCI, bootstrapCI,
  probabilityBands, qualifiedAccuracy,
};
