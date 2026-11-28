#!/usr/bin/env node
/**
 * ODDLY — metrics.js sanity tests. Plain node assertions (jest only covers
 * src .test.ts/.test.tsx files per jest.config.js testMatch/roots).
 *
 * Run:  node scripts/experiments/metrics.test.js
 * Exit 0 = all pass, 1 = failure.
 */

"use strict";

const assert = require("assert");
const M = require("./metrics");

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`  ok  ${name}`); }
  catch (e) { failures++; console.log(`FAIL  ${name}: ${e.message}`); }
}

// ── argmax ──
check("argmaxIdx picks max", () => assert.strictEqual(M.argmaxIdx([0.2, 0.7, 0.1]), 1));

// ── evalMulticlass: perfect predictions ──
check("perfect multiclass → acc 1, brier 0, logloss ~0", () => {
  const probs = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 0]];
  const y = [0, 1, 2, 0];
  const r = M.evalMulticlass(probs, y);
  assert.strictEqual(r.n, 4);
  assert.strictEqual(r.accuracy, 1);
  assert.ok(Math.abs(r.brier) < 1e-9);
  assert.ok(r.logloss < 1e-9);
});

// ── evalMulticlass: known small case ──
// p=[0.6,0.3,0.1] y=0 → correct; brier per-sample = ((0.4)^2+(0.3)^2+(0.1)^2)/3 = 0.0867
// p=[0.5,0.5,0.0] y=1 → argmax tie → picks 0 → wrong; brier=((0.5)^2+(-0.5)^2+(0)^2)/3=0.1667
// logloss = -(ln0.6 + ln0.5)/2
check("multiclass metrics on hand-computed case", () => {
  const r = M.evalMulticlass([[0.6, 0.3, 0.1], [0.5, 0.5, 0]], [0, 1]);
  assert.strictEqual(r.accuracy, 0.5);
  const expectedBrier = (0.26 / 3 + 0.5 / 3) / 2;
  assert.ok(Math.abs(r.brier - expectedBrier) < 1e-9, `brier ${r.brier} vs ${expectedBrier}`);
  const expectedLL = -(Math.log(0.6) + Math.log(0.5)) / 2;
  assert.ok(Math.abs(r.logloss - expectedLL) < 1e-9);
  assert.deepStrictEqual(r.pickDist, { 0: 2 }); // both argmax to class 0
});

// ── evalBinary ──
check("binary eval", () => {
  const r = M.evalBinary([{ p: 0.9, y: 1 }, { p: 0.8, y: 1 }, { p: 0.3, y: 0 }, { p: 0.6, y: 0 }]);
  assert.strictEqual(r.n, 4);
  assert.strictEqual(r.accuracy, 0.75); // last one wrong
  assert.ok(Math.abs(r.meanP - 0.65) < 1e-9);
  assert.ok(Math.abs(r.actualRate - 0.5) < 1e-9);
});

// ── wilsonCI ──
check("wilsonCI sane bounds", () => {
  const [lo, hi] = M.wilsonCI(50, 100);
  assert.ok(lo > 0.4 && lo < 0.5 && hi > 0.5 && hi < 0.6);
  assert.deepStrictEqual(M.wilsonCI(0, 0), [NaN, NaN]);
});

// ── reliabilityBuckets ──
check("reliability buckets: perfectly calibrated → gap ~0", () => {
  const pairs = [];
  // 100 pairs p=0.7, 70 y=1 (deterministic mix)
  for (let i = 0; i < 70; i++) pairs.push({ p: 0.7, y: 1 });
  for (let i = 0; i < 30; i++) pairs.push({ p: 0.7, y: 0 });
  const b = M.reliabilityBuckets(pairs, 10);
  const bucket = b.find((x) => x.lo === 0.7);
  assert.ok(bucket, "expected bucket 0.7");
  assert.strictEqual(bucket.n, 100);
  assert.ok(Math.abs(bucket.actual - 0.7) < 1e-9);
  assert.ok(Math.abs(bucket.gap) < 1e-9);
});

// ── bootstrapCI deterministic ──
check("bootstrapCI deterministic + brackets mean", () => {
  const xs = Array.from({ length: 200 }, (_, i) => (i % 10) / 10);
  const [a1, b1] = M.bootstrapCI(xs, M.mean, 500, 0.05, 42);
  const [a2, b2] = M.bootstrapCI(xs, M.mean, 500, 0.05, 42);
  assert.deepStrictEqual([a1, b1], [a2, b2]);
  assert.ok(a1 < M.mean(xs) && b1 > M.mean(xs));
});

// ── probabilityBands / qualifiedAccuracy ──
check("probability bands + qualified accuracy", () => {
  const sel = [];
  for (let i = 0; i < 100; i++) sel.push({ prob: 0.45 + (i % 10) / 100, correct: i % 2 }); // 0.45–0.54
  for (let i = 0; i < 100; i++) sel.push({ prob: 0.8, correct: i < 80 ? 1 : 0 }); // 80%
  const bands = M.probabilityBands(sel);
  const hi = bands.find((b) => b.lo === 0.8);
  assert.ok(hi && hi.n === 100 && Math.abs(hi.accuracy - 0.8) < 1e-9);
  const qa = M.qualifiedAccuracy(sel, [0.7, 0.75]);
  const q75 = qa.find((q) => q.threshold === 0.75);
  assert.strictEqual(q75.n, 100);
  assert.strictEqual(q75.accuracy, 0.8);
});

// ── evalMulticlass renormalizes unnormalized rows ──
check("unnormalized probs renormalized", () => {
  const r = M.evalMulticlass([[2, 0, 0]], [0]);
  assert.strictEqual(r.accuracy, 1);
  assert.ok(Math.abs(r.brier) < 1e-9);
});

console.log(failures ? `\n${failures} FAILURE(S)` : "\nall tests passed");
process.exit(failures ? 1 : 0);
