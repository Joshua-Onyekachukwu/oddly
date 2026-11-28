#!/usr/bin/env node
/**
 * ODDLY — Scoreline-derived betting markets experiment (scoreline-markets-v1).
 *
 * Builds FULL scoreline probability matrices walk-forward over the 27,314
 * replay matches (data/eval/replay-1x2-records.json, index-aligned with
 * data/research-dataset.json — verified by date AND score), then derives and
 * evaluates every market computable from the grid:
 *
 *   Model A "poisson-6m" : attack/defence rates over prior 180 days
 *                          (same window/shrinkage as run-baseline-suite.js)
 *   Model B "dc-tau"     : same lambdas + Dixon-Coles low-score tau (rho=-0.10)
 *                          on cells (0,0),(1,0),(0,1),(1,1), renormalized
 *                          (same adjustment as worker/models/market-dixon-coles.js)
 *
 *   Markets (binary unless noted):
 *     - exact-score   : top-1/top-5 hit rate, scoreline Brier (full-sum over
 *                       the grid), scoreline logloss, top-1 prob bands
 *     - margin        : home/away win by exactly 1, exactly 2, by >=2
 *     - odd/even      : P(total goals even)
 *     - team totals   : home/away over 0.5 / 1.5 / 2.5
 *     - clean sheet   : home CS (away scores 0), away CS
 *     - win to nil    : home win & away 0, away win & home 0
 *     - BTTS          : grid-derived (compared vs champion bttsY/bttsYR)
 *     - OU lines      : over 0.5..4.5 from total-goals distribution
 *                       (champion o25 compared where available)
 *
 * For every binary market: accuracy/Brier/logloss on ALL matches,
 * 10-bin reliability curve, and qualified-accuracy at prob>=0.6..0.9 for BOTH
 * sides (bet YES at p, or bet NO at 1-p) → the ticket-feasibility analysis for
 * the ~2.00-odds engine (needs calibrated prob >= ~0.75).
 *
 * Strictly chronological; team rates use prior-window scores only.
 * Results appended to data/experiments/registry.jsonl under runId
 * `run-...`; regenerate docs via `node scripts/experiments/report.js`.
 *
 * Usage: node scripts/experiments/run-scoreline-markets.js [--limit N]
 * Runtime: ~2-4 min (dataset JSON ~200MB load dominates).
 */

"use strict";

const fs = require("fs");
const path = require("path");
const M = require("./metrics");
const registry = require("./registry");

const ROOT = path.join(__dirname, "..", "..");
const DATASET = path.join(ROOT, "data", "research-dataset.json");
const RECORDS = path.join(ROOT, "data", "eval", "replay-1x2-records.json");
const RECAL = path.join(ROOT, "data", "calibration", "1x2-recal.json");

const GRID_N = 9;          // score grid 0..9 per team (tail <1e-6, same as DC model)
const WINDOW_DAYS = 180;   // Poisson challenger lookback (same as baseline suite)
const SHRINK_K = 8;
const LG_AVG_GOALS = 1.348;
const DC_RHO = -0.10;      // Dixon-Coles low-score correlation
const QA_THRESHOLDS = [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];

const clampP = (p) => Math.min(1 - 1e-12, Math.max(1e-12, p));

// ── Poisson challenger (copied from run-baseline-suite.js; predict() split
//    into predictLambdas() so we can build full grids for both variants) ──
function poissonPmf(lambda, k) {
  let p = Math.exp(-lambda);
  if (k === 0) return p;
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

class PoissonChallenger {
  constructor(windowDays = WINDOW_DAYS, shrinkK = SHRINK_K, lgAvg = LG_AVG_GOALS) {
    this.windowMs = windowDays * 86400000;
    this.k = shrinkK;
    this.lgAvg = lgAvg;
    this.teams = new Map();
  }
  _team(name) {
    let t = this.teams.get(name);
    if (!t) { t = []; this.teams.set(name, t); }
    return t;
  }
  _prune(list, nowMs) {
    while (list.length && nowMs - list[0].t > this.windowMs) list.shift();
  }
  _rates(name, nowMs, side) {
    const list = this._team(name);
    this._prune(list, nowMs);
    let gf = 0, ga = 0, n = 0;
    for (const m of list) {
      if (side === "home" && !m.isHome) continue;
      if (side === "away" && m.isHome) continue;
      gf += m.gf; ga += m.ga; n++;
    }
    const att = (gf + this.k * this.lgAvg) / (n + this.k);
    const def = (ga + this.k * this.lgAvg) / (n + this.k);
    return { att, def, n };
  }
  predictLambdas(home, away, dateStr) {
    const nowMs = new Date(dateStr + "T12:00:00Z").getTime();
    const h = this._rates(home, nowMs, "home");
    const aw = this._rates(away, nowMs, "away");
    return {
      lh: Math.max((h.att * aw.def) / this.lgAvg, 0.05),
      la: Math.max((aw.att * h.def) / this.lgAvg, 0.05),
    };
  }
  observe(home, away, hs, as, dateStr) {
    const t = new Date(dateStr + "T12:00:00Z").getTime();
    this._team(home).push({ t, gf: hs, ga: as, isHome: true });
    this._team(away).push({ t, gf: as, ga: hs, isHome: false });
  }
}

// ── Grid construction ─────────────────────────────────────────────────────
function pmfArray(lambda, n) {
  const a = new Array(n + 1);
  for (let i = 0; i <= n; i++) a[i] = poissonPmf(lambda, i);
  return a;
}

function dcTau(x, y, lh, la, rho) {
  if (x === 0 && y === 0) return Math.max(0, 1 - lh * la * rho);
  if (x === 1 && y === 0) return Math.max(0, 1 + la * rho);
  if (x === 0 && y === 1) return Math.max(0, 1 + lh * rho);
  if (x === 1 && y === 1) return Math.max(0, 1 - rho);
  return 1;
}

/** Build L1-normalized score grid (row=home goals, col=away goals). */
function buildGrid(hg, ag, lh, la, rho) {
  const n = GRID_N;
  const g = new Array(n + 1);
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    g[i] = new Array(n + 1);
    for (let j = 0; j <= n; j++) {
      const p = hg[i] * ag[j] * (rho ? dcTau(i, j, lh, la, rho) : 1);
      g[i][j] = p;
      sum += p;
    }
  }
  if (sum > 0) for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) g[i][j] /= sum;
  return g;
}

// ── Market derivation: push [p,y] pairs into flat arrays ─────────────────
// markets: Map name -> flat array [p0,y0,p1,y1,...]
function deriveMarkets(g, hs, as, markets) {
  const n = GRID_N;
  const hg = new Array(n + 1).fill(0); // home goals dist
  const ag = new Array(n + 1).fill(0); // away goals dist
  const tg = new Array(2 * n + 1).fill(0); // total goals dist
  // margin dist: index = i-j offset by n  → m[k] = P(home-away = k-n)
  const mgH = new Array(2 * n + 1).fill(0);
  const mgA = new Array(2 * n + 1).fill(0);
  let pBTTS = 0, pEven = 0, pHomeCS = 0, pAwayCS = 0, pWTNH = 0, pWTNA = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const p = g[i][j];
      hg[i] += p; ag[j] += p; tg[i + j] += p;
      mgH[i - j + n] += p; mgA[j - i + n] += p;
      if (i > 0 && j > 0) pBTTS += p;
      if ((i + j) % 2 === 0) pEven += p;
      if (j === 0) { pHomeCS += p; if (i > 0) pWTNH += p; }   // home clean sheet; WTN needs i>j too — j=0 & i>0 ⇒ i>j ✓
      if (i === 0) { pAwayCS += p; if (j > 0) pWTNA += p; }   // away clean sheet; WTN needs j>i — i=0 & j>0 ⇒ j>i ✓
    }
  }
  const put = (name, p, y) => {
    let a = markets.get(name);
    if (!a) { a = []; markets.set(name, a); }
    a.push(p, y);
  };
  // margin: exactly 1 / exactly 2 / >=2 for each side
  // home margin m = i-j; home wins by exactly k ⇔ mgH[n+k]; >=2 ⇔ sum k>=2
  const hBy1 = mgH[n + 1], hBy2 = mgH[n + 2];
  let hGE2 = 0; for (let k = n + 2; k <= 2 * n; k++) hGE2 += mgH[k];
  const aBy1 = mgA[n + 1], aBy2 = mgA[n + 2];
  let aGE2 = 0; for (let k = n + 2; k <= 2 * n; k++) aGE2 += mgA[k];
  const yH1 = (hs - as) === 1 ? 1 : 0, yH2 = (hs - as) === 2 ? 1 : 0, yHGE2 = (hs - as) >= 2 ? 1 : 0;
  const yA1 = (as - hs) === 1 ? 1 : 0, yA2 = (as - hs) === 2 ? 1 : 0, yAGE2 = (as - hs) >= 2 ? 1 : 0;
  put("margin-home-by-1", hBy1, yH1);
  put("margin-home-by-2", hBy2, yH2);
  put("margin-home-by-ge2", hGE2, yHGE2);
  put("margin-away-by-1", aBy1, yA1);
  put("margin-away-by-2", aBy2, yA2);
  put("margin-away-by-ge2", aGE2, yAGE2);
  // odd/even total
  put("total-even", pEven, (hs + as) % 2 === 0 ? 1 : 0);
  // team totals: over line L ⇔ goals > L ⇔ count >= floor(L)+1
  for (const line of [0.5, 1.5, 2.5]) {
    const k = Math.floor(line) + 1;
    let pH = 0, pA = 0;
    for (let t = k; t <= n; t++) { pH += hg[t]; pA += ag[t]; }
    put(`home-over-${line}`, pH, hs > line ? 1 : 0);
    put(`away-over-${line}`, pA, as > line ? 1 : 0);
  }
  // clean sheets
  put("home-clean-sheet", pHomeCS, as === 0 ? 1 : 0);
  put("away-clean-sheet", pAwayCS, hs === 0 ? 1 : 0);
  // win to nil
  put("home-win-to-nil", pWTNH, hs > as && as === 0 ? 1 : 0);
  put("away-win-to-nil", pWTNA, as > hs && hs === 0 ? 1 : 0);
  // BTTS
  put("btts", pBTTS, hs > 0 && as > 0 ? 1 : 0);
  // OU lines 0.5..4.5 (over)
  for (const line of [0.5, 1.5, 2.5, 3.5, 4.5]) {
    const k = Math.floor(line) + 1;
    let p = 0;
    for (let t = k; t < tg.length; t++) p += tg[t];
    put(`over-${line}`, p, hs + as > line ? 1 : 0);
  }
  return { hg, ag, tg };
}

// ── Flat-array metric helpers (avoid materializing {p,y} objects) ─────────
function evalBinaryFlat(a) {
  const n = a.length / 2;
  let correct = 0, bs = 0, ll = 0, ps = 0, ys = 0;
  for (let i = 0; i < a.length; i += 2) {
    const p = clampP(a[i]), y = a[i + 1];
    if ((p >= 0.5 ? 1 : 0) === y) correct++;
    bs += (p - y) * (p - y);
    ll += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    ps += p; ys += y;
  }
  return {
    n,
    accuracy: n ? correct / n : NaN,
    ci95: n ? M.wilsonCI(correct, n) : [NaN, NaN],
    brier: n ? bs / n : NaN,
    logloss: n ? ll / n : NaN,
    meanP: n ? ps / n : NaN,
    actualRate: n ? ys / n : NaN,
  };
}

function reliabilityFlat(a, bins = 10) {
  const acc = Array.from({ length: bins }, () => ({ n: 0, p: 0, y: 0 }));
  for (let i = 0; i < a.length; i += 2) {
    const p = a[i], y = a[i + 1];
    const b = Math.min(bins - 1, Math.max(0, Math.floor(clampP(p) * bins)));
    acc[b].n++; acc[b].p += p; acc[b].y += y;
  }
  const out = [];
  for (let b = 0; b < bins; b++) {
    const c = acc[b];
    if (!c.n) continue;
    const actual = c.y / c.n, meanP = c.p / c.n;
    out.push({
      lo: +(b / bins).toFixed(2), hi: +((b + 1) / bins).toFixed(2), n: c.n,
      meanPred: +meanP.toFixed(4), actual: +actual.toFixed(4),
      gap: +(meanP - actual).toFixed(4),
      ci95: M.wilsonCI(Math.round(actual * c.n), c.n).map((x) => +x.toFixed(4)),
    });
  }
  return out;
}

/** Qualified accuracy on flat pairs; side=+1 bets YES (prob=p), side=-1 bets NO (prob=1-p). */
function qualifiedFlat(a, side = 1) {
  return QA_THRESHOLDS.map((t) => {
    let n = 0, c = 0, pSum = 0;
    for (let i = 0; i < a.length; i += 2) {
      const p = side === 1 ? a[i] : 1 - a[i];
      const y = side === 1 ? a[i + 1] : 1 - a[i + 1];
      if (p >= t) { n++; pSum += p; if (y === 1) c++; }
    }
    return n ? {
      threshold: t, n, coverage: +(n / (a.length / 2)).toFixed(4),
      accuracy: +(c / n).toFixed(4), meanProb: +(pSum / n).toFixed(4),
      ci95: M.wilsonCI(c, n).map((x) => +x.toFixed(4)),
    } : { threshold: t, n: 0, coverage: 0, accuracy: NaN };
  });
}

// ── Champion recalibration (same as run-baseline-suite.js) ────────────────
function recalibrateRecords(records) {
  let recal = null;
  try { recal = JSON.parse(fs.readFileSync(RECAL, "utf8")); } catch { return; }
  const bp = recal.btts;
  for (const r of records) {
    if (bp && typeof bp.a === "number" && typeof bp.b === "number" && typeof r.bttsY === "number") {
      const p = Math.min(Math.max(r.bttsY, 1e-6), 1 - 1e-6);
      const logit = Math.log(p / (1 - p));
      r.bttsYR = 1 / (1 + Math.exp(-(bp.a * logit + bp.b)));
    } else {
      r.bttsYR = r.bttsY;
    }
  }
}

const fmt = (x, d = 4) => (typeof x === "number" && isFinite(x) ? +x.toFixed(d) : x);

async function main() {
  const args = process.argv.slice(2);
  const limit = args.includes("--limit") ? parseInt(args[args.indexOf("--limit") + 1]) : Infinity;

  console.log("[scoreline] loading records + dataset…");
  const recData = JSON.parse(fs.readFileSync(RECORDS, "utf8"));
  let records = recData.records;
  const dataset = JSON.parse(fs.readFileSync(DATASET, "utf8"));
  let matches = dataset.data;
  if (limit !== Infinity) { matches = matches.slice(0, limit); records = records.slice(0, limit); }

  let dateMis = 0, scoreMis = 0, unsorted = 0, nullGoals = 0;
  for (let i = 0; i < Math.min(records.length, matches.length); i++) {
    if (records[i].d !== matches[i].date) dateMis++;
    if (i && matches[i].date < matches[i - 1].date) unsorted++;
    if (records[i].hs !== matches[i].home_goals || records[i].as !== matches[i].away_goals) scoreMis++;
  }
  console.log(`[scoreline] records=${records.length} matches=${matches.length} dateMis=${dateMis} scoreMis=${scoreMis} unsorted=${unsorted}`);
  if (unsorted > 0 || dateMis > 0) throw new Error("alignment/ordering failure — aborting");
  if (scoreMis > 0) console.log(`[scoreline] WARNING: ${scoreMis} score mismatches — using dataset scores as truth`);

  recalibrateRecords(records);

  // Champion binary pairs (flat): bttsY, bttsYR, o25 — evaluated alongside grid markets
  const champBttsY = [], champBttsYR = [], champO25 = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i], r = records[i];
    if (!r || m.home_goals == null || m.away_goals == null) { nullGoals++; continue; }
    const hg = m.home_goals, ag = m.away_goals;
    champBttsY.push(r.bttsY, hg > 0 && ag > 0 ? 1 : 0);
    champBttsYR.push(r.bttsYR, hg > 0 && ag > 0 ? 1 : 0);
    champO25.push(r.o25, hg + ag > 2.5 ? 1 : 0);
  }

  // ── Walk-forward pass: build both grids per match, derive markets ──
  const MODELS = ["poisson-6m", "dc-tau"];
  const markets = {}; // model -> Map(name -> flat array)
  for (const m of MODELS) markets[m] = new Map();
  // exact-score accumulators per model
  const ex = {};
  for (const m of MODELS) {
    ex[m] = { top1p: [], hit1: [], hit5: [], pAct: [], sumP2: [], over8: 0 };
  }

  const pois = new PoissonChallenger();
  const t0 = Date.now();
  let used = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const r = records[i];
    if (!r || m.home_goals == null || m.away_goals == null) continue;
    const home = m.home_team, away = m.away_team;
    const hs = m.home_goals, as = m.away_goals;
    const { lh, la } = pois.predictLambdas(home, away, m.date);
    const hgP = pmfArray(lh, GRID_N), agP = pmfArray(la, GRID_N);

    for (const model of MODELS) {
      const rho = model === "dc-tau" ? DC_RHO : 0;
      const g = buildGrid(hgP, agP, lh, la, rho);
      deriveMarkets(g, hs, as, markets[model]);

      // exact score stats
      let top1p = -1, top1i = -1, top1j = -1, sumP2 = 0;
      const cells = [];
      for (let a = 0; a <= GRID_N; a++) {
        for (let b = 0; b <= GRID_N; b++) {
          const p = g[a][b];
          sumP2 += p * p;
          cells.push({ p, i: a, j: b });
          if (p > top1p) { top1p = p; top1i = a; top1j = b; }
        }
      }
      cells.sort((x, y) => y.p - x.p);
      let hit5 = 0;
      for (let k = 0; k < 5; k++) if (cells[k].i === hs && cells[k].j === as) { hit5 = 1; break; }
      const pAct = (hs <= GRID_N && as <= GRID_N) ? g[hs][as] : 0;
      if (hs > GRID_N || as > GRID_N) ex[model].over8++;
      ex[model].top1p.push(top1p);
      ex[model].hit1.push(top1i === hs && top1j === as ? 1 : 0);
      ex[model].hit5.push(hit5);
      ex[model].pAct.push(pAct);
      ex[model].sumP2.push(sumP2);
    }

    pois.observe(home, away, hs, as, m.date);
    used++;
    if (used % 5000 === 0) console.log(`  ... ${used}/${matches.length} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  console.log(`[scoreline] walk-forward done in ${((Date.now() - t0) / 1000).toFixed(0)}s, matches=${used}`);

  // ── Exact-score metrics ──
  function exactScoreMetrics(e) {
    const n = e.hit1.length;
    const acc1 = e.hit1.reduce((s, v) => s + v, 0) / n;
    const acc5 = e.hit5.reduce((s, v) => s + v, 0) / n;
    const meanTop1 = e.top1p.reduce((s, v) => s + v, 0) / n;
    // scoreline Brier (FULL sum over classes, standard multiclass Brier):
    //   sum_k (p_k - y_k)^2 = sumP2 - 2*p_actual + 1   (grid L1-normalized)
    let brier = 0, ll = 0;
    for (let i = 0; i < n; i++) {
      brier += e.sumP2[i] - 2 * e.pAct[i] + 1;
      ll += -Math.log(clampP(e.pAct[i]));
    }
    // top-1 confidence bands (qualified accuracy on predicted scoreline)
    const sels = e.top1p.map((p, i) => ({ prob: p, correct: e.hit1[i] }));
    const bands = M.probabilityBands(sels, [0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3, 1.01]);
    const qa = M.qualifiedAccuracy(sels, [0.08, 0.1, 0.12, 0.15, 0.2]);
    return {
      n, top1Accuracy: fmt(acc1), top1Ci95: M.wilsonCI(e.hit1.reduce((s, v) => s + v, 0), n).map((x) => fmt(x)),
      top5HitRate: fmt(acc5), meanTop1Prob: fmt(meanTop1),
      brierFull: fmt(brier / n), logloss: fmt(ll / n),
      matchesBeyondGrid: e.over8,
      top1Bands: bands, top1Qualified: qa,
    };
  }

  // ── Evaluate all binary markets ──
  // result[model][marketName] = {eval, rel, qualYes, qualNo}
  const results = {};
  for (const model of MODELS) {
    results[model] = {};
    for (const [name, flat] of markets[model]) {
      results[model][name] = {
        eval: evalBinaryFlat(flat),
        rel: reliabilityFlat(flat, 10),
        qualYes: qualifiedFlat(flat, 1),
        qualNo: qualifiedFlat(flat, -1),
      };
    }
  }
  // champion comparisons
  const champRes = {
    "btts-champ-raw": { eval: evalBinaryFlat(champBttsY), rel: reliabilityFlat(champBttsY, 10), qualYes: qualifiedFlat(champBttsY, 1), qualNo: qualifiedFlat(champBttsY, -1) },
    "btts-champ-recal": { eval: evalBinaryFlat(champBttsYR), rel: reliabilityFlat(champBttsYR, 10), qualYes: qualifiedFlat(champBttsYR, 1), qualNo: qualifiedFlat(champBttsYR, -1) },
    "over2.5-champ": { eval: evalBinaryFlat(champO25), rel: reliabilityFlat(champO25, 10), qualYes: qualifiedFlat(champO25, 1), qualNo: qualifiedFlat(champO25, -1) },
  };

  // ── Ticket feasibility: all market×model×side with n>=30 at prob>=0.75 ──
  const ticketRows = [];
  for (const model of MODELS) {
    for (const [name, res] of Object.entries(results[model])) {
      for (const [sideName, qual] of [["YES", res.qualYes], ["NO", res.qualNo]]) {
        for (const q of qual) {
          if (q.n >= 30 && q.threshold >= 0.7) {
            ticketRows.push({ model, market: name, side: sideName, ...q });
          }
        }
      }
    }
  }
  for (const [name, res] of Object.entries(champRes)) {
    for (const [sideName, qual] of [["YES", res.qualYes], ["NO", res.qualNo]]) {
      for (const q of qual) {
        if (q.n >= 30 && q.threshold >= 0.7) ticketRows.push({ model: "champion", market: name, side: sideName, ...q });
      }
    }
  }
  // best calibrated selections at >=0.75
  const ticket75 = ticketRows
    .filter((r) => r.threshold === 0.75 && r.accuracy != null)
    .sort((a, b) => b.accuracy - a.accuracy);
  const ticket80 = ticketRows
    .filter((r) => r.threshold === 0.8 && r.accuracy != null)
    .sort((a, b) => b.accuracy - a.accuracy);

  // ── Registry entries ──
  const runId = `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const EXP = "scoreline-markets-v1";
  const period = {
    trainPeriod: "n/a (walk-forward: 180-day prior-score window, shrinkK=8)",
    validPeriod: "n/a",
    testPeriod: "2021-07-23→2026-05-24 (all matches; strictly per-match out-of-sample)",
  };
  const mkEntry = (market, modelVersion, metrics, baselineComparison, verdict, notes, featuresUsed = []) => ({
    experimentId: `${EXP}/${market.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    runId, modelVersion, market, nMatches: used, featuresUsed,
    trainPeriod: period.trainPeriod, validPeriod: period.validPeriod, testPeriod: period.testPeriod,
    competition: "association-football",
    metrics, baselineComparison, verdict, notes,
  });
  const FEATS = ["hs/as score history (180d window)", "league avg goals 1.348", "home/away rate splits"];
  const entries = [];

  // 1. Exact score — one entry per model
  for (const model of MODELS) {
    const e = exactScoreMetrics(ex[model]);
    entries.push(mkEntry(
      "EXACT-SCORE", `${model} score-grid`, {
        top1Accuracy: e.top1Accuracy, top1Ci95: e.top1Ci95,
        top5HitRate: e.top5HitRate, meanTop1Prob: e.meanTop1Prob,
        brierFull: e.brierFull, logloss: e.logloss,
        top1Bands: e.top1Bands, top1Qualified: e.top1Qualified,
      },
      { interpretation: "Honest negative expected: football scorelines are near-uniform over ~30 plausible cells; top-1 ~8-12% is typical. Brier/logloss measure distribution quality." },
      `Exact score ${model}: top-1 ${(e.top1Accuracy * 100).toFixed(2)}% (n=${e.n}), top-5 ${(e.top5HitRate * 100).toFixed(2)}%, mean top-1 prob ${(e.meanTop1Prob * 100).toFixed(2)}%, Brier(full) ${e.brierFull.toFixed(4)}, logloss ${e.logloss.toFixed(4)}.`,
      "Score matrix 0..9 goals/team, L1-normalized. Brier = standard multiclass sum over ~81-100 cells. Actual score outside grid counted as p=0 (n=" + e.matchesBeyondGrid + ").",
      FEATS
    ));
  }

  // 2-8. Binary markets — one entry per market family, both models inside metrics
  const MARKET_GROUPS = {
    MARGIN: ["margin-home-by-1", "margin-home-by-2", "margin-home-by-ge2", "margin-away-by-1", "margin-away-by-2", "margin-away-by-ge2"],
    "ODD-EVEN": ["total-even"],
    "TEAM-TOTALS": ["home-over-0.5", "home-over-1.5", "home-over-2.5", "away-over-0.5", "away-over-1.5", "away-over-2.5"],
    "CLEAN-SHEET": ["home-clean-sheet", "away-clean-sheet"],
    "WIN-TO-NIL": ["home-win-to-nil", "away-win-to-nil"],
    BTTS: ["btts"],
    "OU-LINES": ["over-0.5", "over-1.5", "over-2.5", "over-3.5", "over-4.5"],
  };
  for (const [group, names] of Object.entries(MARKET_GROUPS)) {
    const metrics = {};
    for (const model of MODELS) {
      metrics[model] = {};
      for (const name of names) {
        const r = results[model][name];
        metrics[model][name] = {
          accuracy: fmt(r.eval.accuracy), ci95: r.eval.ci95.map((x) => fmt(x)),
          brier: fmt(r.eval.brier), logloss: fmt(r.eval.logloss),
          meanP: fmt(r.eval.meanP), actualRate: fmt(r.eval.actualRate),
          reliability: r.rel,
          qualYesT75: r.qualYes.find((q) => q.threshold === 0.75) || null,
          qualNoT75: r.qualNo.find((q) => q.threshold === 0.75) || null,
        };
      }
    }
    // champion comparison where applicable
    const baselineComparison = {};
    if (group === "BTTS") {
      baselineComparison.champion = {
        bttsRaw: { accuracy: fmt(champRes["btts-champ-raw"].eval.accuracy), brier: fmt(champRes["btts-champ-raw"].eval.brier), logloss: fmt(champRes["btts-champ-raw"].eval.logloss), meanP: fmt(champRes["btts-champ-raw"].eval.meanP), actualRate: fmt(champRes["btts-champ-raw"].eval.actualRate) },
        bttsRecal: { accuracy: fmt(champRes["btts-champ-recal"].eval.accuracy), brier: fmt(champRes["btts-champ-recal"].eval.brier), logloss: fmt(champRes["btts-champ-recal"].eval.logloss), meanP: fmt(champRes["btts-champ-recal"].eval.meanP), actualRate: fmt(champRes["btts-champ-recal"].eval.actualRate) },
        reliabilityRecal: champRes["btts-champ-recal"].rel,
      };
    }
    if (group === "OU-LINES") {
      baselineComparison.championOver2_5 = {
        accuracy: fmt(champRes["over2.5-champ"].eval.accuracy), brier: fmt(champRes["over2.5-champ"].eval.brier), logloss: fmt(champRes["over2.5-champ"].eval.logloss), meanP: fmt(champRes["over2.5-champ"].eval.meanP), actualRate: fmt(champRes["over2.5-champ"].eval.actualRate),
        note: "champion stores only the 2.5 line; other lines are grid-model only",
      };
    }
    // auto-verdict: best sub-market by Brier
    let best = null;
    for (const model of MODELS) for (const name of names) {
      const e = results[model][name].eval;
      if (!best || e.brier < best.brier) best = { model, name, ...e };
    }
    entries.push(mkEntry(
      group, "poisson-6m + dc-tau score grids",
      metrics, baselineComparison,
      `${group}: best sub-market ${best.name} (${best.model}) acc ${(best.accuracy * 100).toFixed(1)}%, Brier ${best.brier.toFixed(4)}, actualRate ${(best.actualRate * 100).toFixed(1)}%. See per-market reliability buckets + qualified accuracy (prob>=0.75 both sides) for calibration/ticket analysis.`,
      "All markets derived from the same per-match score grid; y from actual scores. Reliability buckets are 10 equal-width bins; qualYes/qualNo = qualified accuracy betting the event YES/NO at claimed prob>=0.75.",
      FEATS
    ));
  }

  // 9. Ticket feasibility summary
  const top75 = ticket75.slice(0, 15).map((r) => ({
    market: `${r.model}/${r.market}`, side: r.side, n: r.n,
    coverage: r.coverage, acc: r.accuracy, ci95: r.ci95, meanProb: r.meanProb,
  }));
  const top80 = ticket80.slice(0, 15).map((r) => ({
    market: `${r.model}/${r.market}`, side: r.side, n: r.n,
    coverage: r.coverage, acc: r.accuracy, ci95: r.ci95, meanProb: r.meanProb,
  }));
  entries.push(mkEntry(
    "TICKET-FEASIBILITY", "poisson-6m + dc-tau + champion",
    {
      note: "Selections with claimed prob>=0.75 (and >=0.80) across ALL derived markets, both YES and NO sides, n>=30. acc = realized win rate; CI95 = Wilson. A ~2.00-odds ticket needs realized acc >~52% at these thresholds — anything >=0.75 claimed AND realized >=0.75 is a genuine edge candidate.",
      probGe75: top75,
      probGe80: top80,
      counts: { ge75rows: ticket75.length, ge80rows: ticket80.length },
    },
    {},
    `At claimed prob>=0.75: ${ticket75.length} market/side combos qualify (n>=30). Top realized acc: ${top75.slice(0, 3).map((r) => `${r.market} ${r.side} ${(r.acc * 100).toFixed(1)}%`).join("; ") || "none"}. See probGe75/probGe80 lists.`,
    "Coverage is fraction of all matches. meanProb = average claimed prob on selections (should be ~0.75-0.95; gap vs acc = calibration error on the high end)."
  ));

  const written = registry.append(entries);
  console.log(`[scoreline] appended ${written} entries → ${registry.REGISTRY_PATH} (runId=${runId})`);

  // ── Console summary ──
  console.log("\n===== SCORELINE MARKETS SUMMARY =====");
  for (const model of MODELS) {
    const e = exactScoreMetrics(ex[model]);
    console.log(`\n[${model}] EXACT SCORE: top1 ${(e.top1Accuracy * 100).toFixed(2)}% | top5 ${(e.top5HitRate * 100).toFixed(2)}% | meanTop1 ${(e.meanTop1Prob * 100).toFixed(2)}% | Brier ${e.brierFull.toFixed(4)} | LL ${e.logloss.toFixed(4)}`);
    for (const [group, names] of Object.entries(MARKET_GROUPS)) {
      console.log(`  ${group}:`);
      for (const name of names) {
        const r = results[model][name];
        const ev = r.eval;
        const q75 = [...r.qualYes, ...r.qualNo].find((q) => q.threshold === 0.75);
        const qstr = q75 && q75.n ? ` | @>=0.75 n=${q75.n} acc=${(q75.accuracy * 100).toFixed(1)}%` : "";
        console.log(`    ${name.padEnd(24)} acc=${(ev.accuracy * 100).toFixed(1)}% brier=${ev.brier.toFixed(4)} ll=${ev.logloss.toFixed(4)} meanP=${(ev.meanP * 100).toFixed(1)}% actual=${(ev.actualRate * 100).toFixed(1)}%${qstr}`);
      }
    }
  }
  console.log("\nChampion BTTS raw:", JSON.stringify({ acc: +champRes["btts-champ-raw"].eval.accuracy.toFixed(4), brier: +champRes["btts-champ-raw"].eval.brier.toFixed(4), meanP: +champRes["btts-champ-raw"].eval.meanP.toFixed(4), actual: +champRes["btts-champ-raw"].eval.actualRate.toFixed(4) }));
  console.log("Champion BTTS recal:", JSON.stringify({ acc: +champRes["btts-champ-recal"].eval.accuracy.toFixed(4), brier: +champRes["btts-champ-recal"].eval.brier.toFixed(4), meanP: +champRes["btts-champ-recal"].eval.meanP.toFixed(4), actual: +champRes["btts-champ-recal"].eval.actualRate.toFixed(4) }));
  console.log("Champion O2.5:", JSON.stringify({ acc: +champRes["over2.5-champ"].eval.accuracy.toFixed(4), brier: +champRes["over2.5-champ"].eval.brier.toFixed(4), meanP: +champRes["over2.5-champ"].eval.meanP.toFixed(4), actual: +champRes["over2.5-champ"].eval.actualRate.toFixed(4) }));
  console.log("\nTop ticket candidates @claimed>=0.75:");
  for (const r of top75.slice(0, 12)) console.log(`  ${r.market} ${r.side} n=${r.n} cov=${(r.coverage * 100).toFixed(2)}% acc=${(r.acc * 100).toFixed(1)}% meanP=${r.meanProb} ci=[${r.ci95}]`);
  console.log(`\nrunId=${runId} — run 'node scripts/experiments/report.js' for docs/experiments/LATEST-REPORT.md`);
}

main().catch((e) => { console.error(e); process.exit(1); });
