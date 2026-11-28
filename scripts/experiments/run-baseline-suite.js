#!/usr/bin/env node
/**
 * ODDLY — Baseline experiment suite (Part 3: experimentation framework).
 *
 * Evaluates, on the 27,314-match strict walk-forward replay records
 * (data/eval/replay-1x2-records.json, aligned 1:1 by index with
 * data/research-dataset.json), in CHRONOLOGICAL order (never shuffled):
 *
 *   1X2 market:
 *     - champion      : production ensemble fin probs + post-hoc recalibration
 *                       (data/calibration/1x2-recal.json tempBias+btts Platt —
 *                       same re-application as scripts/eval-dixon-coles.js)
 *     - champion-pre  : same records' `fin` BEFORE recalibration (ablation)
 *     - poisson-6m    : simple expanding-window Poisson challenger fitted on
 *                       the last 180 days of scores only (attack/defence rates
 *                       with shrinkage; ~60 lines, zero deps)
 *     - baselines     : always-H / always-D / always-A accuracy + a constant
 *                       base-rate probability model (full metrics)
 *     - market-implied: NOT available historically → registry note only
 *     - dixon-coles   : aggregate metrics imported from
 *                       data/eval/dixon-coles-latest.json (no per-match probs
 *                       stored → paired comparison impossible from artifacts)
 *
 *   BTTS / OU2.5 markets (derived from the same per-match probs):
 *     - champion bttsYR / o25, poisson BTTS/Over2.5 from its goal grid,
 *       evaluated as binary probability forecasts.
 *
 *   Breakdowns: per-league (top 10 by match count), early/recent period split,
 *   and probability-band + qualified-accuracy analysis on champion selections
 *   (the "90% research" data: actual win rate per confidence bucket).
 *
 * Every result is appended to data/experiments/registry.jsonl via
 * scripts/experiments/registry.js under one runId. Then run
 * `node scripts/experiments/report.js` to regenerate
 * docs/experiments/LATEST-REPORT.md.
 *
 * Usage: node scripts/experiments/run-baseline-suite.js [--limit N]
 * Runtime: ~1-3 min (dataset JSON is ~200MB-class; Poisson loop is O(n·window)).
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
const DC_LATEST = path.join(ROOT, "data", "eval", "dixon-coles-latest.json");

const RES_IDX = { H: 0, D: 1, A: 2 };
const WINDOW_DAYS = 180;      // Poisson challenger lookback
const SHRINK_K = 8;           // shrinkage strength toward league avg
const LG_AVG_GOALS = 1.348;   // measured: total goals / (2·matches) on dataset
const POISSON_MAX_GOALS = 8;  // grid 0..8 (tail mass <0.1%)

// ── Recalibration (identical to scripts/eval-dixon-coles.js recalibrateRecords) ──
function recalibrateRecords(records) {
  let recal = null;
  try { recal = JSON.parse(fs.readFileSync(RECAL, "utf8")); } catch { return records; }
  const theta = recal.theta;
  const bp = recal.btts;
  for (const r of records) {
    if (Array.isArray(theta) && theta.length >= 3 && Array.isArray(r.fin)) {
      const [alpha, bH, bD] = theta;
      const p = [r.fin[0], r.fin[1], r.fin[2]];
      const s = [
        alpha * Math.log(Math.max(p[0], 1e-6)) + bH,
        alpha * Math.log(Math.max(p[1], 1e-6)) + bD,
        alpha * Math.log(Math.max(p[2], 1e-6)),
      ];
      const mx = Math.max(s[0], s[1], s[2]);
      const e = s.map((v) => Math.exp(v - mx));
      const t = e[0] + e[1] + e[2];
      r.finR = [e[0] / t, e[1] / t, e[2] / t];
    } else {
      r.finR = r.fin;
    }
    if (bp && typeof bp.a === "number" && typeof bp.b === "number" && typeof r.bttsY === "number") {
      const p = Math.min(Math.max(r.bttsY, 1e-6), 1 - 1e-6);
      const logit = Math.log(p / (1 - p));
      r.bttsYR = 1 / (1 + Math.exp(-(bp.a * logit + bp.b)));
    } else {
      r.bttsYR = r.bttsY;
    }
  }
  return records;
}

// ── Simple Poisson challenger ─────────────────────────────────────────────
// Per-team deque of the last WINDOW_DAYS of matches. For a fixture we compute
// home/away attack & defence rates with shrinkage toward LG_AVG_GOALS, then
//   λ_home = homeGFrate(home)·awayGArate(away)/LG_AVG
//   λ_away = awayGFrate(away)·homeGArate(home)/LG_AVG
// Home advantage emerges from home/away splits (no extra fudge factor).
function poissonPmf(lambda, k) {
  // iterative pmf: P(0)=e^-λ, P(k)=P(k-1)·λ/k — stable for λ≤~4
  let p = Math.exp(-lambda);
  if (k === 0) return p;
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function poissonOutcomeProbs(hLambda, aLambda) {
  const N = POISSON_MAX_GOALS;
  const hg = new Array(N + 1), ag = new Array(N + 1);
  for (let i = 0; i <= N; i++) { hg[i] = poissonPmf(hLambda, i); ag[i] = poissonPmf(aLambda, i); }
  let pH = 0, pD = 0, pA = 0, pBTTS = 0, pO25 = 0;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const p = hg[i] * ag[j];
      if (i > j) pH += p; else if (i === j) pD += p; else pA += p;
      if (i > 0 && j > 0) pBTTS += p;
      if (i + j > 2) pO25 += p;
    }
  }
  const tailH = 1 - hg.reduce((s, v) => s + v, 0); // >8 goals, tiny; fold into outcomes
  // renormalize over grid for cleanliness
  const tot = pH + pD + pA || 1;
  return {
    x12: [pH / tot, pD / tot, pA / tot],
    bttsY: pBTTS / tot,
    o25: pO25 / tot,
    lambdas: [hLambda, aLambda],
  };
}

class PoissonChallenger {
  constructor(windowDays = WINDOW_DAYS, shrinkK = SHRINK_K, lgAvg = LG_AVG_GOALS) {
    this.windowMs = windowDays * 86400000;
    this.k = shrinkK;
    this.lgAvg = lgAvg;
    this.teams = new Map(); // name -> [{t,gf,ga,isHome}]
  }
  _team(name) {
    let t = this.teams.get(name);
    if (!t) { t = []; this.teams.set(name, t); }
    return t;
  }
  _prune(list, nowMs) {
    while (list.length && nowMs - list[0].t > this.windowMs) list.shift();
  }
  // rates for one side of `name`'s matches: attack=goals for, defence=goals against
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
  predict(home, away, dateStr) {
    const nowMs = new Date(dateStr + "T12:00:00Z").getTime();
    const h = this._rates(home, nowMs, "home");   // home team's HOME attack/defence
    const aw = this._rates(away, nowMs, "away");  // away team's AWAY attack/defence
    // λ_home = home team's HOME attack × away team's AWAY defence / lgAvg
    const lh = (h.att * aw.def) / this.lgAvg;
    // λ_away = away team's AWAY attack × home team's HOME defence / lgAvg
    const la = (aw.att * h.def) / this.lgAvg;
    return poissonOutcomeProbs(Math.max(lh, 0.05), Math.max(la, 0.05));
  }
  observe(home, away, hs, as, dateStr) {
    const t = new Date(dateStr + "T12:00:00Z").getTime();
    this._team(home).push({ t, gf: hs, ga: as, isHome: true });
    this._team(away).push({ t, gf: as, ga: hs, isHome: false });
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────
function toIdx(res) { return RES_IDX[res]; }

function fmt(x, d = 4) { return typeof x === "number" ? +x.toFixed(d) : x; }

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2);
  const limit = args.includes("--limit") ? parseInt(args[args.indexOf("--limit") + 1]) : Infinity;

  console.log("[suite] loading records + dataset + recalibration…");
  const recData = JSON.parse(fs.readFileSync(RECORDS, "utf8"));
  let records = recData.records;
  const dataset = JSON.parse(fs.readFileSync(DATASET, "utf8"));
  let matches = dataset.data;
  if (limit !== Infinity) { matches = matches.slice(0, limit); records = records.slice(0, limit); }

  // Verify chronological order + index alignment (records[i] ↔ matches[i])
  let dateMismatches = 0, unsorted = 0;
  for (let i = 0; i < Math.min(records.length, matches.length); i++) {
    if (records[i].d !== matches[i].date) dateMismatches++;
    if (i && matches[i].date < matches[i - 1].date) unsorted++;
  }
  console.log(`[suite] records=${records.length} matches=${matches.length} dateMismatches=${dateMismatches} unsortedPairs=${unsorted}`);
  if (unsorted > 0) throw new Error("dataset not chronological — aborting (hard rule)");
  const aligned = dateMismatches === 0 && records.length === matches.length;
  if (!aligned) console.log("[suite] WARNING: index alignment imperfect — paired metrics use matched subset");

  recalibrateRecords(records);

  // ── Pass 1: champion metrics (no loop needed — probs already stored) ──
  const idxRes = records.map((r) => toIdx(r.res));
  const championProbs = records.map((r) => r.finR || r.fin);
  const champPreProbs = records.map((r) => r.fin);
  const champ = M.evalMulticlass(championProbs, idxRes);
  const champPre = M.evalMulticlass(champPreProbs, idxRes);

  // Baselines
  const baseRates = { H: 0, D: 0, A: 0 };
  for (const r of records) baseRates[r.res]++;
  const nAll = records.length;
  const baseProbModel = records.map(() => [
    baseRates.H / nAll, baseRates.D / nAll, baseRates.A / nAll,
  ]);
  const baseRateEval = M.evalMulticlass(baseProbModel, idxRes);
  const always = {};
  for (const [name, yi] of [["always-home", 0], ["always-draw", 1], ["always-away", 2]]) {
    const correct = idxRes.filter((y) => y === yi).length;
    always[name] = { accuracy: correct / nAll, n: nAll, ci95: M.wilsonCI(correct, nAll) };
  }

  // ── Pass 2: Poisson challenger (walk-forward over scores) ──
  console.log("[suite] running Poisson challenger (180-day expanding window)…");
  const pois = new PoissonChallenger();
  const poisProbs = new Array(records.length);
  const poisBtts = new Array(records.length);
  const poisO25 = new Array(records.length);
  let poisSkipped = 0;
  const t0 = Date.now();

  // team names needed → from dataset (records lack them)
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m.home_goals == null || m.away_goals == null) { poisSkipped++; continue; }
    const home = m.home_team, away = m.away_team;
    const pred = pois.predict(home, away, m.date);
    poisProbs[i] = pred.x12;
    poisBtts[i] = pred.bttsY;
    poisO25[i] = pred.o25;
    pois.observe(home, away, m.home_goals, m.away_goals, m.date);
    if (i % 5000 === 0) console.log(`  ... ${i}/${matches.length} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  console.log(`[suite] poisson done in ${((Date.now() - t0) / 1000).toFixed(0)}s (skipped=${poisSkipped})`);

  // Evaluate poisson on the aligned index set (skip null-goal rows)
  const poisIdx = [], poisY = [];
  const poisBttsPairs = [], poisO25Pairs = [];
  const champBttsPairs = [], champO25Pairs = [], champBttsRawPairs = [];
  const champSelections = []; // {prob, correct, res, league, date} for band analysis
  const poisSelections = [];
  const leagueAcc = {};       // per-league accumulators
  const periodAcc = { early: { c: 0, n: 0 }, recent: { c: 0, n: 0 } };

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const r = records[i];
    if (!r || m.home_goals == null || m.away_goals == null || !poisProbs[i]) continue;
    const yi = toIdx(r.res);
    poisIdx.push(i); poisY.push(yi);
    const pArg = M.argmaxIdx(poisProbs[i]);

    // champion selection record for band analysis (use recalibrated finR)
    const cp = championProbs[i];
    const cArg = M.argmaxIdx(cp);
    const cTop = cp[cArg];
    const cCorrect = cArg === yi ? 1 : 0;
    champSelections.push({ prob: cTop, correct: cCorrect, res: r.res, lg: r.lg, d: r.d });
    const pp = poisProbs[i];
    const pArg2 = M.argmaxIdx(pp);
    poisSelections.push({ prob: pp[pArg2], correct: pArg2 === yi ? 1 : 0 });

    // binary markets
    const yBtts = (m.home_goals > 0 && m.away_goals > 0) ? 1 : 0;
    const yO25 = (m.home_goals + m.away_goals > 2.5) ? 1 : 0;
    poisBttsPairs.push({ p: poisBtts[i], y: yBtts });
    poisO25Pairs.push({ p: poisO25[i], y: yO25 });
    champBttsPairs.push({ p: r.bttsYR, y: yBtts });
    champO25Pairs.push({ p: r.o25, y: yO25 });
    champBttsRawPairs.push({ p: r.bttsY, y: yBtts });

    // league + period breakdowns (champion & poisson argmax)
    if (!leagueAcc[r.lg]) leagueAcc[r.lg] = { n: 0, champC: 0, poisC: 0, homeW: 0 };
    const L = leagueAcc[r.lg];
    L.n++;
    if (cCorrect) L.champC++;
    if (pArg2 === yi) L.poisC++;
    if (yi === 0) L.homeW++;
    const per = r.d >= "2025-06-01" ? "recent" : "early";
    periodAcc[per].n++;
    if (cCorrect) periodAcc[per].c++;
  }

  const poisEval = M.evalMulticlass(poisIdx.map((i) => poisProbs[i]), poisY);

  const runId = `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const EXP = "EXP-baseline-suite";

  // ── Dixon-Coles challenger: aggregate-only artifact ──
  let dcEntry = null;
  if (fs.existsSync(DC_LATEST)) {
    const dc = JSON.parse(fs.readFileSync(DC_LATEST, "utf8"));
    const m1 = dc.markets && dc.markets["1X2"];
    dcEntry = {
      experimentId: "EXP-baseline-suite/dixon-coles-1x2",
      runId,
      modelVersion: "market-dixon-coles.js DixonColesTracker (see artifact)",
      featuresUsed: ["EWMA attack/defence", "DC tau rho=-0.10", "homeAdv=1.22", "alpha=0.02"],
      trainPeriod: "walk-forward EWMA", validPeriod: "n/a", testPeriod: dc.dataset && dc.dataset.range ? `${dc.dataset.range.from}→${dc.dataset.range.to}` : "2021-07→2026-05",
      competition: "association-football", market: "1X2", nMatches: m1 ? m1.n : null,
      metrics: m1 ? { accuracy: m1.argmaxAccuracy, ci95: m1.ci95, brier: m1.meanBrier, logloss: m1.multiclassLogLoss } : {},
      baselineComparison: dc.pairedBlendVsEnsemble ? {
        note: "Paired blend analysis in artifact: 1X2 blend w=0.2 → second-half acc 0.4792 / mcLL 1.0327 vs ensemble-only 0.4685 / 1.0443; DC-only second-half 0.4743 / 1.05.",
        secondHalf: dc.pairedBlendVsEnsemble["1X2"] && dc.pairedBlendVsEnsemble["1X2"].secondHalf,
      } : {},
      verdict: m1 ? `DC argmax acc ${(m1.argmaxAccuracy * 100).toFixed(1)}% vs champion ${(champ.accuracy * 100).toFixed(1)}%; honest blend gives +~1pp acc on held-out half — candidate for ensemble weight, not a replacement.` : "no 1X2 metrics in artifact",
      notes: `Source: ${path.relative(ROOT, DC_LATEST)}. Per-match probs NOT stored → paired re-eval impossible; numbers imported as-is.`,
    };
  }

  // ── Registry entries ──
  const period = { trainPeriod: "n/a (walk-forward)", validPeriod: "n/a", testPeriod: "2021-07-23→2026-05-24 (all records; strictly per-match out-of-sample)" };
  const entries = [];
  const mkEntry = (modelVersion, market, nMatches, metrics, baselineComparison, verdict, notes, extra = {}) => ({
    experimentId: `${EXP}/${market.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    runId,
    modelVersion, market, nMatches,
    featuresUsed: extra.featuresUsed || [],
    trainPeriod: period.trainPeriod, validPeriod: period.validPeriod, testPeriod: period.testPeriod,
    competition: "association-football",
    metrics, baselineComparison, verdict, notes,
  });

  // Champion 1X2
  entries.push(mkEntry(
    "v2.0-meta-ensemble + 1x2-recal-v1 (production)", "1X2", champ.n,
    { accuracy: fmt(champ.accuracy), ci95: champ.ci95.map((x) => fmt(x)), brier: fmt(champ.brier), logloss: fmt(champ.logloss), meanTopProb: fmt(champ.meanTopProb), pickDist: champ.pickDist },
    { vsPoisson: { brierDeltaPct: fmt((1 - champ.brier / poisEval.brier) * 100, 1), accDelta: fmt(champ.accuracy - poisEval.accuracy, 4) }, vsBaseRateModel: { brierDeltaPct: fmt((1 - champ.brier / baseRateEval.brier) * 100, 1) } },
    `Champion 1X2: acc ${(champ.accuracy * 100).toFixed(2)}% (CI ${(champ.ci95[0] * 100).toFixed(1)}–${(champ.ci95[1] * 100).toFixed(1)}%), Brier ${champ.brier.toFixed(4)}, logloss ${champ.logloss.toFixed(4)}.`,
    "fin = post-recal production probs (1x2-recal.json tempBias θ=[0.596,0.393,-0.175] + btts Platt). Records are strict walk-forward; no shuffling.",
    { featuresUsed: ["f[15]: eloDiff,ppG,F/G/A rates,cleanSheet,winRates,streak,fatigue,h2h,eloHome,eloAway", "ensemble sub-models: market-1x2+draw+goals+btts+dc+cross-signals"] }
  ));

  // Champion pre-recal ablation
  entries.push(mkEntry(
    "v2.0-meta-ensemble PRE-recalibration (ablation)", "1X2", champPre.n,
    { accuracy: fmt(champPre.accuracy), ci95: champPre.ci95.map((x) => fmt(x)), brier: fmt(champPre.brier), logloss: fmt(champPre.logloss), meanTopProb: fmt(champPre.meanTopProb) },
    { recalDelta: { acc: fmt(champ.accuracy - champPre.accuracy, 4), brier: fmt(champPre.brier - champ.brier, 4), logloss: fmt(champPre.logloss - champ.logloss, 4) } },
    `Pre-recal ablation: acc ${(champPre.accuracy * 100).toFixed(2)}%, Brier ${champPre.brier.toFixed(4)} — recalibration effect shown in baselineComparison.`,
    "Isolates the contribution of data/calibration/1x2-recal.json."
  ));

  // Poisson challenger
  entries.push(mkEntry(
    "exp-poisson-6m-v1 (attack/defence rates, 180d window, shrinkK=8)", "1X2", poisEval.n,
    { accuracy: fmt(poisEval.accuracy), ci95: poisEval.ci95.map((x) => fmt(x)), brier: fmt(poisEval.brier), logloss: fmt(poisEval.logloss), meanTopProb: fmt(poisEval.meanTopProb), pickDist: poisEval.pickDist },
    { vsChampion: { accDelta: fmt(poisEval.accuracy - champ.accuracy, 4), brierDeltaPct: fmt((1 - poisEval.brier / champ.brier) * 100, 1), loglossDelta: fmt(poisEval.logloss - champ.logloss, 4) } },
    `Poisson challenger: acc ${(poisEval.accuracy * 100).toFixed(2)}%, Brier ${poisEval.brier.toFixed(4)} vs champion ${(champ.accuracy * 100).toFixed(2)}% / ${champ.brier.toFixed(4)} — ${poisEval.brier < champ.brier ? "BETTER Brier (probability quality)" : "worse on both"}.`,
    "Fitted per-match on prior 180 days of scores only; zero deps; team rates shrunk toward 1.348 goals/game. Home advantage emerges from home/away rate splits.",
    { featuresUsed: ["hs/as score history (180d)", "league avg goals constant 1.348"] }
  ));

  // Baselines: always-X accuracy entries
  for (const [name, yi] of [["always-home", 0], ["always-draw", 1], ["always-away", 2]]) {
    entries.push(mkEntry(
      `baseline-${name}`, "1X2", always[name].n,
      { accuracy: fmt(always[name].accuracy), ci95: always[name].ci95.map((x) => fmt(x)) },
      { interpretation: "Trivial predictor; accuracy equals outcome base rate." },
      `${name}: ${(always[name].accuracy * 100).toFixed(2)}% — base-rate floor.`,
      "Argmax-only baseline (no probability forecast → Brier/logloss n/a)."
    ));
  }
  // Base-rate constant-probability model
  entries.push(mkEntry(
    "baseline-empirical-base-rates", "1X2", baseRateEval.n,
    { accuracy: fmt(baseRateEval.accuracy), ci95: baseRateEval.ci95.map((x) => fmt(x)), brier: fmt(baseRateEval.brier), logloss: fmt(baseRateEval.logloss) },
    { vsChampion: { brierDeltaPct: fmt((1 - champ.brier / baseRateEval.brier) * 100, 1) } },
    `Constant base-rate probs [${baseProbModel[0].map((x) => x.toFixed(3))}] → acc ${(baseRateEval.accuracy * 100).toFixed(2)}% (always picks H). Skill floor for probability forecasts.`,
    "Predicts empirical outcome frequencies for every match — the honest 'no-skill' probability baseline."
  ));

  // Market-implied: cannot test
  entries.push({
    experimentId: `${EXP}/1x2`, runId,
    modelVersion: "market-implied (bookmaker odds)", market: "1X2",
    nMatches: null, featuresUsed: [], competition: "association-football",
    trainPeriod: period.trainPeriod, validPeriod: period.validPeriod, testPeriod: period.testPeriod,
    metrics: {}, baselineComparison: {},
    verdict: "cannot-test",
    notes: "odds_snapshots only cover ~2026-11+ (post-dates the 2021-07→2026-05 replay window). Market-implied benchmark needs historical odds; revisit when odds history accumulates.",
  });

  // Dixon-Coles aggregate entry
  if (dcEntry) entries.push(dcEntry);

  // BTTS entries
  const champBttsE = M.evalBinary(champBttsPairs);
  const poisBttsE = M.evalBinary(poisBttsPairs);
  const champBttsRawE = M.evalBinary(champBttsRawPairs);
  entries.push(mkEntry(
    "v2.0-meta-ensemble bttsYR (Platt-recalibrated)", "BTTS", champBttsE.n,
    { accuracy: fmt(champBttsE.accuracy), ci95: champBttsE.ci95.map((x) => fmt(x)), brier: fmt(champBttsE.brier), logloss: fmt(champBttsE.logloss), meanP: fmt(champBttsE.meanP), actualRate: fmt(champBttsE.actualRate) },
    { vsPoissonBtts: { brierDelta: fmt(poisBttsE.brier - champBttsE.brier, 4), loglossDelta: fmt(poisBttsE.logloss - champBttsE.logloss, 4) }, rawVsRecal: { brierDelta: fmt(champBttsRawE.brier - champBttsE.brier, 4) } },
    `Champion BTTS-Yes: acc ${(champBttsE.accuracy * 100).toFixed(2)}%, Brier ${champBttsE.brier.toFixed(4)} (raw ${champBttsRawE.brier.toFixed(4)}).`,
    "y=1 iff both teams scored. bttsYR = Platt-recalibrated bttsY.",
    { featuresUsed: ["ensemble btts sub-model + goals model"] }
  ));
  entries.push(mkEntry(
    "exp-poisson-6m-v1 BTTS", "BTTS", poisBttsE.n,
    { accuracy: fmt(poisBttsE.accuracy), ci95: poisBttsE.ci95.map((x) => fmt(x)), brier: fmt(poisBttsE.brier), logloss: fmt(poisBttsE.logloss), meanP: fmt(poisBttsE.meanP), actualRate: fmt(poisBttsE.actualRate) },
    { vsChampionBtts: { brierDelta: fmt(champBttsE.brier - poisBttsE.brier, 4) } },
    `Poisson BTTS-Yes: acc ${(poisBttsE.accuracy * 100).toFixed(2)}%, Brier ${poisBttsE.brier.toFixed(4)}.`,
    "P(both score ≥1) from the Poisson goal grid."
  ));

  // OU2.5 entries
  const champO25E = M.evalBinary(champO25Pairs);
  const poisO25E = M.evalBinary(poisO25Pairs);
  entries.push(mkEntry(
    "v2.0-meta-ensemble o25", "OU2.5", champO25E.n,
    { accuracy: fmt(champO25E.accuracy), ci95: champO25E.ci95.map((x) => fmt(x)), brier: fmt(champO25E.brier), logloss: fmt(champO25E.logloss), meanP: fmt(champO25E.meanP), actualRate: fmt(champO25E.actualRate) },
    { vsPoissonO25: { brierDelta: fmt(poisO25E.brier - champO25E.brier, 4), loglossDelta: fmt(poisO25E.logloss - champO25E.logloss, 4) } },
    `Champion Over2.5: acc ${(champO25E.accuracy * 100).toFixed(2)}%, Brier ${champO25E.brier.toFixed(4)}.`,
    "y=1 iff total goals > 2.5. NOTE: no recalibration exists for OU in 1x2-recal.json — raw ensemble prob.",
    { featuresUsed: ["ensemble goals sub-model"] }
  ));
  entries.push(mkEntry(
    "exp-poisson-6m-v1 Over2.5", "OU2.5", poisO25E.n,
    { accuracy: fmt(poisO25E.accuracy), ci95: poisO25E.ci95.map((x) => fmt(x)), brier: fmt(poisO25E.brier), logloss: fmt(poisO25E.logloss), meanP: fmt(poisO25E.meanP), actualRate: fmt(poisO25E.actualRate) },
    { vsChampionO25: { brierDelta: fmt(champO25E.brier - poisO25E.brier, 4) } },
    `Poisson Over2.5: acc ${(poisO25E.accuracy * 100).toFixed(2)}%, Brier ${poisO25E.brier.toFixed(4)}.`,
    "P(total > 2.5) from the Poisson goal grid."
  ));

  // Reliability / calibration buckets for champion 1X2 (top-prob deciles)
  const champTopPairs = champSelections.map((s) => ({ p: s.prob, y: s.correct }));
  const champCal = M.reliabilityBuckets(champTopPairs, 10);
  const poisTopPairs = poisSelections.map((s) => ({ p: s.prob, y: s.correct }));
  const poisCal = M.reliabilityBuckets(poisTopPairs, 10);
  entries.push(mkEntry(
    "v2.0-meta-ensemble 1X2 calibration-curve", "1X2-calibration", champSelections.length,
    { reliabilityBuckets: champCal },
    { vsPoissonCalibration: { buckets: poisCal } },
    "Reliability buckets: predicted top-prob decile vs actual argmax accuracy. gap>0 = overconfident.",
    "Calibration curve of champion argmax confidence — primary input for the 90%-accuracy research track."
  ));

  // Probability bands + qualified accuracy (champion)
  const bands = M.probabilityBands(champSelections, [0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01]);
  const qa = M.qualifiedAccuracy(champSelections);
  const bandsPois = M.probabilityBands(poisSelections, [0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01]);
  entries.push(mkEntry(
    "v2.0-meta-ensemble 1X2 qualified-accuracy", "1X2-qualified", champSelections.length,
    { probabilityBands: bands, qualifiedAccuracy: qa, poissonProbabilityBands: bandsPois },
    {},
    `At prob≥0.7 champion covers ${((qa.find((q) => q.threshold === 0.7) || {}).coverage * 100 || 0).toFixed(1)}% of matches at acc ${(((qa.find((q) => q.threshold === 0.7) || {}).accuracy || 0) * 100).toFixed(1)}%. See bands for full curve.`,
    "THE 90%-research dataset: actual win rate per confidence band + coverage at each threshold."
  ));

  // Per-league breakdown entry
  const topLeagues = Object.entries(leagueAcc).sort((a, b) => b[1].n - a[1].n).slice(0, 10)
    .map(([lg, v]) => ({
      league: lg, n: v.n,
      champAcc: fmt(v.champC / v.n), champCi: M.wilsonCI(v.champC, v.n).map((x) => fmt(x)),
      poisAcc: fmt(v.poisC / v.n), poisCi: M.wilsonCI(v.poisC, v.n).map((x) => fmt(x)),
      homeWinRate: fmt(v.homeW / v.n),
    }));
  entries.push(mkEntry(
    "per-league breakdown (top 10)", "1X2-leagues", null,
    { leagues: topLeagues },
    {},
    "Champion vs Poisson argmax accuracy per league (top 10 by volume).",
    "leagueAcc accumulated over aligned matches only."
  ));

  // Period split entry
  entries.push(mkEntry(
    "period split @2025-06-01", "1X2-periods", null,
    {
      early: { n: periodAcc.early.n, champAcc: fmt(periodAcc.early.c / periodAcc.early.n), ci95: M.wilsonCI(periodAcc.early.c, periodAcc.early.n).map((x) => fmt(x)) },
      recent: { n: periodAcc.recent.n, champAcc: fmt(periodAcc.recent.c / periodAcc.recent.n), ci95: M.wilsonCI(periodAcc.recent.c, periodAcc.recent.n).map((x) => fmt(x)) },
    },
    {},
    `Champion 1X2 acc: early ${(periodAcc.early.c / periodAcc.early.n * 100).toFixed(2)}% (n=${periodAcc.early.n}) vs recent ${(periodAcc.recent.c / periodAcc.recent.n * 100).toFixed(2)}% (n=${periodAcc.recent.n}).`,
    "Same split convention as scripts/eval-walk-forward-replay.js periodStats."
  ));

  const written = registry.append(entries);
  console.log(`[suite] appended ${written} entries → ${registry.REGISTRY_PATH} (runId=${runId})`);

  // ── Console summary ──
  console.log("\n===== BASELINE SUITE SUMMARY =====");
  console.log(`1X2 argmax accuracy:  champion ${(champ.accuracy * 100).toFixed(2)}% | pre-recal ${(champPre.accuracy * 100).toFixed(2)}% | poisson ${(poisEval.accuracy * 100).toFixed(2)}% | base-rate-model ${(baseRateEval.accuracy * 100).toFixed(2)}%`);
  console.log(`1X2 Brier:           champion ${champ.brier.toFixed(4)} | poisson ${poisEval.brier.toFixed(4)} | base-rate ${baseRateEval.brier.toFixed(4)}`);
  console.log(`1X2 logloss:         champion ${champ.logloss.toFixed(4)} | poisson ${poisEval.logloss.toFixed(4)} | base-rate ${baseRateEval.logloss.toFixed(4)}`);
  console.log(`BTTS brier:          champion ${champBttsE.brier.toFixed(4)} | poisson ${poisBttsE.brier.toFixed(4)}`);
  console.log(`OU2.5 brier:         champion ${champO25E.brier.toFixed(4)} | poisson ${poisO25E.brier.toFixed(4)}`);
  console.log("\nChampion 1X2 probability bands (band → n, acc, meanProb):");
  for (const b of bands) if (b.n) console.log(`  [${b.lo.toFixed(1)}–${b.hi.toFixed(1)}] n=${String(b.n).padStart(5)} acc=${(b.accuracy * 100).toFixed(1)}% meanP=${b.meanProb}`);
  console.log("\nQualified accuracy (prob≥t → coverage, acc):");
  for (const q of qa) if (q.n) console.log(`  ≥${q.threshold}  cov=${(q.coverage * 100).toFixed(1)}%  acc=${(q.accuracy * 100).toFixed(1)}%  n=${q.n}`);
  console.log("\nTop leagues:");
  for (const l of topLeagues) console.log(`  ${l.league} n=${l.n} champ=${(l.champAcc * 100).toFixed(1)}% pois=${(l.poisAcc * 100).toFixed(1)}% homeWin=${(l.homeWinRate * 100).toFixed(1)}%`);
  console.log(`\nrunId=${runId} — run 'node scripts/experiments/report.js' for docs/experiments/LATEST-REPORT.md`);
}

main().catch((e) => { console.error(e); process.exit(1); });
