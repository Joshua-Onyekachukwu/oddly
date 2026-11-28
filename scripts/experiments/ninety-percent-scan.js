#!/usr/bin/env node
/**
 * ODDLY — 90%+ accuracy research scan over the walk-forward replay records.
 *
 * Input:  data/eval/replay-1x2-records.json
 *         {d, lg, hs, as, res, fin:[h,d,a post-recal 1X2 probs], bttsY, o25, f:[15]}
 *         f = [eloDiff, homePPG, awayPPG, homeGF, homeGA, awayGF, awayGA,
 *              cleanSheet, homeWinRate, awayWinRate, streak, fatigue, h2h,
 *              eloHome, eloAway]   (see scripts/eval-dump-1x2-records.js)
 *
 * Outputs: data/experiments/ninety-percent-scan.json (all tables, machine-readable)
 *          console summary of the best cells.
 *
 * Markets analysed (all strictly out-of-sample walk-forward probs):
 *   1X2 argmax by confidence band x league x year x favorite-gap
 *   Double Chance 1X / X2 / 12   (p derived from fin)
 *   Draw-No-Bet Home / Away      (draw = push; accuracy reported BOTH ways:
 *                                 decided-only AND counting pushes as wrong —
 *                                 conservative choice documented in report)
 *   BTTS "No"                    (pNo = 1 - bttsY; y=0 iff NOT both scored)
 *   OU 2.5 Under                 (pUnder = 1 - o25; y=0 iff total > 2.5)
 *   Home-win prob bands          (fin[0] >= t → bet Home; realized = res==='H')
 *
 * Usage: node scripts/experiments/ninety-percent-scan.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { wilsonCI } = require("./metrics");
const registry = require("./registry");

const ROOT = path.join(__dirname, "..", "..");
const IN = path.join(ROOT, "data", "eval", "replay-1x2-records.json");
const OUT = path.join(ROOT, "data", "experiments", "ninety-percent-scan.json");

const LEAGUE_NAMES = {
  E0: "Premier League", E1: "Championship", E2: "League One", E3: "League Two",
  D1: "Bundesliga", D2: "2. Bundesliga",
  SP1: "La Liga", SP2: "La Liga 2",
  I1: "Serie A", I2: "Serie B",
  F1: "Ligue 1", F2: "Ligue 2",
  N1: "Eredivisie", B1: "Belgian Pro League", P1: "Primeira Liga",
  T1: "Süper Lig", SC0: "Scottish Premiership",
};

const RES_IDX = { H: 0, D: 1, A: 2 };

function loadRecords() {
  const d = JSON.parse(fs.readFileSync(IN, "utf8"));
  return d.records;
}

/** Accumulator: push {p, y} style rows, then summarize. */
function makeAcc() {
  return { n: 0, c: 0, pSum: 0, rows: [] };
}
function add(acc, p, y) {
  acc.n++;
  acc.c += y ? 1 : 0;
  acc.pSum += p;
  acc.rows.push({ p: +p.toFixed(6), y: y ? 1 : 0 });
}
function summary(acc) {
  if (!acc.n) return { n: 0 };
  const ci = wilsonCI(acc.c, acc.n);
  return {
    n: acc.n,
    correct: acc.c,
    acc: +(acc.c / acc.n).toFixed(4),
    ci95: [+ci[0].toFixed(4), +ci[1].toFixed(4)],
    meanP: +(acc.pSum / acc.n).toFixed(4),
  };
}
/** Group rows of a master array by a key function into {key: acc}. */
function groupBy(rows, keyFn) {
  const g = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (k == null) continue;
    if (!g.has(k)) g.set(k, makeAcc());
    add(g.get(k), r.p, r.y);
  }
  return g;
}
function bandOf(p, edges) {
  for (let i = 0; i < edges.length - 1; i++) {
    if (p >= edges[i] && p < edges[i + 1]) return `${edges[i].toFixed(2)}-${edges[i + 1].toFixed(2)}`;
  }
  if (p >= edges[edges.length - 1]) return `${edges[edges.length - 1].toFixed(2)}+`;
  return null;
}
function summarizeGroups(g) {
  const entries = g instanceof Map ? [...g.entries()] : Object.entries(g);
  entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const out = {};
  for (const [k, acc] of entries) out[k] = summary(acc);
  return out;
}

// ── Per-record derived quantities ──
function derive(r) {
  const [h, d, a] = r.fin;
  const pickIdx = h >= d && h >= a ? 0 : d >= a ? 1 : 2; // argmax
  const pickProb = r.fin[pickIdx];
  const yIdx = RES_IDX[r.res];
  const correct = pickIdx === yIdx ? 1 : 0;
  // favorite strength gap: eloDiff is home-favoring (+65 HA baked in).
  // For an away pick the favorite is the away side → gap = -eloDiff.
  const eloDiff = r.f ? r.f[0] : 0;
  const favGap = pickIdx === 0 ? eloDiff : pickIdx === 2 ? -eloDiff : 0;
  const year = r.d.slice(0, 4);
  return { pickIdx, pick: "HDA"[pickIdx], pickProb, correct, eloDiff, favGap, year, h, d, a };
}

function main() {
  const records = loadRecords();
  console.log(`[scan] ${records.length} records`);

  // Precompute derived fields once.
  const R = records.map((r) => {
    const dv = derive(r);
    const bothScored = r.hs > 0 && r.as > 0 ? 1 : 0;
    const over25 = r.hs + r.as > 2.5 ? 1 : 0;
    return { r, dv, bothScored, over25, year: dv.year };
  });

  const out = { generatedAt: new Date().toISOString(), n: records.length, leagueNames: LEAGUE_NAMES };

  // ══════════════════════════════════════════════════════════════════
  // 1. 1X2 argmax by probability band (global)
  // ══════════════════════════════════════════════════════════════════
  const edges = [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 1.01];
  const bandRows = R.map(({ dv }) => ({ p: dv.pickProb, y: dv.correct }));
  const bandsGlobal = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const lo = edges[i], hi = edges[i + 1];
    const sel = bandRows.filter((s) => s.p >= lo && s.p < hi);
    if (!sel.length) { bandsGlobal.push({ lo, hi: hi === 1.01 ? 1 : hi, n: 0 }); continue; }
    const c = sel.reduce((s, x) => s + x.y, 0);
    bandsGlobal.push({
      lo, hi: hi === 1.01 ? 1 : hi, n: sel.length,
      acc: +(c / sel.length).toFixed(4),
      ci95: wilsonCI(c, sel.length).map((x) => +x.toFixed(4)),
      meanP: +(sel.reduce((s, x) => s + x.p, 0) / sel.length).toFixed(4),
    });
  }
  out.bands1x2Global = bandsGlobal;

  // qualified thresholds on 1X2 argmax
  out.qualified1x2 = [0.5, 0.55, 0.6, 0.65, 0.7, 0.72, 0.75, 0.8].map((t) => {
    const sel = bandRows.filter((s) => s.p >= t);
    const c = sel.reduce((s, x) => s + x.y, 0);
    return {
      threshold: t, n: sel.length,
      coverage: +(sel.length / bandRows.length).toFixed(4),
      acc: sel.length ? +(c / sel.length).toFixed(4) : null,
      ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null,
    };
  });

  // ── 1a. prob band × league (bands ≥0.55 where mass exists) ──
  const hiEdges = [0.55, 0.6, 0.65, 0.7, 0.75, 1.01];
  const byLeagueBand = {};
  for (const { r, dv } of R) {
    const b = bandOf(dv.pickProb, hiEdges);
    if (!b) continue;
    const key = `${r.lg}|${b}`;
    if (!byLeagueBand[key]) byLeagueBand[key] = makeAcc();
    add(byLeagueBand[key], dv.pickProb, dv.correct);
  }
  out.bands1x2League = summarizeGroups(byLeagueBand);

  // ── 1b. prob band × year ──
  const byYearBand = {};
  for (const { dv, year } of R) {
    const b = bandOf(dv.pickProb, hiEdges);
    if (!b) continue;
    const key = `${year}|${b}`;
    if (!byYearBand[key]) byYearBand[key] = makeAcc();
    add(byYearBand[key], dv.pickProb, dv.correct);
  }
  out.bands1x2Year = summarizeGroups(byYearBand);

  // ── 1c. prob band × pick side ──
  const byPickBand = {};
  for (const { dv } of R) {
    const b = bandOf(dv.pickProb, hiEdges);
    if (!b) continue;
    const key = `${dv.pick}|${b}`;
    if (!byPickBand[key]) byPickBand[key] = makeAcc();
    add(byPickBand[key], dv.pickProb, dv.correct);
  }
  out.bands1x2Pick = summarizeGroups(byPickBand);

  // ── 1d. favorite-gap buckets within high bands ──
  const gapEdges = [-1e9, 0, 25, 50, 75, 100, 150, 1e9];
  const byGapBand = {};
  for (const { dv } of R) {
    if (dv.pick === "D") continue;
    const b = bandOf(dv.pickProb, hiEdges);
    if (!b) continue;
    let gb = null;
    for (let i = 0; i < gapEdges.length - 1; i++) {
      if (dv.favGap >= gapEdges[i] && dv.favGap < gapEdges[i + 1]) {
        gb = `${gapEdges[i] === -1e9 ? "-inf" : gapEdges[i]}..${gapEdges[i + 1] === 1e9 ? "inf" : gapEdges[i + 1]}`;
        break;
      }
    }
    if (!gb) continue;
    const key = `${b}|${gb}`;
    if (!byGapBand[key]) byGapBand[key] = makeAcc();
    add(byGapBand[key], dv.pickProb, dv.correct);
  }
  out.bands1x2FavGap = summarizeGroups(byGapBand);

  // ══════════════════════════════════════════════════════════════════
  // 2. Derived high-probability markets
  // ══════════════════════════════════════════════════════════════════
  const derived = {};

  // ── Double Chance: for each record compute the three DC probs and the
  //    argmax DC pick (the "best" DC bet). Also per-option threshold scans.
  const dcOpts = [
    { name: "1X", p: (r) => r.fin[0] + r.fin[1], y: (bothScored, over25, res) => res !== "A" },
    { name: "X2", p: (r) => r.fin[1] + r.fin[2], y: (bothScored, over25, res) => res !== "H" },
    { name: "12", p: (r) => r.fin[0] + r.fin[2], y: (bothScored, over25, res) => res !== "D" },
  ];
  // argmax-DC accuracy overall + by prob band
  {
    const rows = [];
    for (const { r } of R) {
      const ps = dcOpts.map((o) => o.p(r));
      const bi = ps.indexOf(Math.max(...ps));
      rows.push({ p: ps[bi], y: dcOpts[bi].y(0, 0, r.res) ? 1 : 0, opt: dcOpts[bi].name, lg: r.lg, year: r.d.slice(0, 4) });
    }
    derived.dcArgmax = {
      overall: summary((() => { const a = makeAcc(); rows.forEach((x) => add(a, x.p, x.y)); return a; })()),
      byBand: summarizeGroups(groupBy(rows, (x) => bandOf(x.p, [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 1.01]))),
      byOpt: summarizeGroups(groupBy(rows, (x) => x.opt)),
    };
    // threshold scan per option (fixed option, not argmax): prob>=t → bet that DC
    derived.dcThresholds = {};
    for (const o of dcOpts) {
      const rowsT = R.map(({ r }) => ({ p: o.p(r), y: o.y(0, 0, r.res) ? 1 : 0, lg: r.lg, year: r.d.slice(0, 4) }));
      derived.dcThresholds[o.name] = [0.7, 0.75, 0.8, 0.85, 0.9].map((t) => {
        const sel = rowsT.filter((x) => x.p >= t);
        const c = sel.reduce((s, x) => s + x.y, 0);
        return { threshold: t, n: sel.length, acc: sel.length ? +(c / sel.length).toFixed(4) : null, ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null, coverage: +(sel.length / rowsT.length).toFixed(4) };
      });
      // best league cells for this option at the lowest threshold reaching n>=100
      const cells = {};
      for (const x of rowsT.filter((x) => x.p >= 0.75)) {
        const k = x.lg;
        if (!cells[k]) cells[k] = makeAcc();
        add(cells[k], x.p, x.y);
      }
      derived.dcThresholds[o.name + "_byLeague_p75"] = summarizeGroups(cells);
    }
  }

  // ── Draw-No-Bet: home DNB prob = fin[0] (push on draw), away = fin[2].
  //    Convention documented: primary accuracy = decided-only (pushes
  //    excluded); secondary = pushes counted as losses (conservative).
  {
    const rowsH = [], rowsA = [];
    for (const { r } of R) {
      rowsH.push({ p: r.fin[0], res: r.res });
      rowsA.push({ p: r.fin[2], res: r.res });
    }
    derived.dnb = {};
    for (const [side, rows] of [["Home", rowsH], ["Away", rowsA]]) {
      const probIdx = side === "Home" ? 0 : 2;
      const winRes = side === "Home" ? "H" : "A";
      const bands = {};
      const thr = {};
      for (const { p, res } of rows) {
        const decided = res !== "D";
        const won = res === winRes ? 1 : 0;
        const b = bandOf(p, [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 1.01]);
        if (b) {
          if (!bands[b]) bands[b] = { n: 0, nDecided: 0, cDecided: 0, cPushAsLoss: 0, pSum: 0 };
          bands[b].n++; bands[b].pSum += p;
          if (decided) { bands[b].nDecided++; bands[b].cDecided += won; }
          bands[b].cPushAsLoss += won;
        }
      }
      for (const t of [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7]) {
        const sel = rows.filter((x) => x.p >= t);
        const dec = sel.filter((x) => x.res !== "D");
        const cDec = dec.filter((x) => x.res === winRes).length;
        const cAll = sel.filter((x) => x.res === winRes).length;
        thr[t] = {
          n: sel.length,
          coverage: +(sel.length / rows.length).toFixed(4),
          decidedN: dec.length,
          accDecided: dec.length ? +(cDec / dec.length).toFixed(4) : null,
          ciDecided: dec.length ? wilsonCI(cDec, dec.length).map((x) => +x.toFixed(4)) : null,
          accPushLoss: +(cAll / sel.length).toFixed(4),
          pushRate: +(1 - dec.length / sel.length).toFixed(4),
        };
      }
      derived.dnb[side] = {
        bands: Object.fromEntries(Object.entries(bands).map(([k, v]) => [k, {
          n: v.n, nDecided: v.nDecided,
          accDecided: +(v.cDecided / v.nDecided).toFixed(4),
          ciDecided: wilsonCI(v.cDecided, v.nDecided).map((x) => +x.toFixed(4)),
          accPushAsLoss: +(v.cPushAsLoss / v.n).toFixed(4),
          meanP: +(v.pSum / v.n).toFixed(4),
        }])),
        thresholds: thr,
      };
    }
  }

  // ── BTTS "No": bet No when 1-bttsY high (i.e. bttsY low).
  {
    const rows = R.map(({ r, bothScored }) => ({ p: 1 - r.bttsY, y: bothScored ? 0 : 1, lg: r.lg, year: r.d.slice(0, 4), bttsY: r.bttsY }));
    derived.bttsNo = {
      bands: summarizeGroups(groupBy(rows, (x) => bandOf(x.p, [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 1.01]))),
      thresholds: [0.6, 0.65, 0.7, 0.75, 0.8].map((t) => {
        const sel = rows.filter((x) => x.p >= t);
        const c = sel.reduce((s, x) => s + x.y, 0);
        return { threshold: t, n: sel.length, acc: sel.length ? +(c / sel.length).toFixed(4) : null, ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null, coverage: +(sel.length / rows.length).toFixed(4) };
      }),
      byLeague: summarizeGroups(groupBy(rows.filter((x) => x.p >= 0.7), (x) => x.lg)),
    };
    // also BTTS Yes at high prob for completeness
    const rowsY = R.map(({ r, bothScored }) => ({ p: r.bttsY, y: bothScored, lg: r.lg }));
    derived.bttsYes = {
      thresholds: [0.6, 0.65, 0.7, 0.75, 0.8].map((t) => {
        const sel = rowsY.filter((x) => x.p >= t);
        const c = sel.reduce((s, x) => s + x.y, 0);
        return { threshold: t, n: sel.length, acc: sel.length ? +(c / sel.length).toFixed(4) : null, ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null };
      }),
    };
  }

  // ── OU 2.5 Under at high prob; also Over for completeness.
  {
    const rowsU = R.map(({ r, over25 }) => ({ p: 1 - r.o25, y: over25 ? 0 : 1, lg: r.lg, year: r.d.slice(0, 4) }));
    const rowsO = R.map(({ r, over25 }) => ({ p: r.o25, y: over25, lg: r.lg, year: r.d.slice(0, 4) }));
    derived.ou25 = {
      under: {
        bands: summarizeGroups(groupBy(rowsU, (x) => bandOf(x.p, [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 1.01]))),
        thresholds: [0.65, 0.7, 0.75, 0.8].map((t) => {
          const sel = rowsU.filter((x) => x.p >= t);
          const c = sel.reduce((s, x) => s + x.y, 0);
          return { threshold: t, n: sel.length, acc: sel.length ? +(c / sel.length).toFixed(4) : null, ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null, coverage: +(sel.length / rowsU.length).toFixed(4) };
        }),
        byLeague_p70: summarizeGroups(groupBy(rowsU.filter((x) => x.p >= 0.7), (x) => x.lg)),
      },
      over: {
        bands: summarizeGroups(groupBy(rowsO, (x) => bandOf(x.p, [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 1.01]))),
        thresholds: [0.65, 0.7, 0.75, 0.8].map((t) => {
          const sel = rowsO.filter((x) => x.p >= t);
          const c = sel.reduce((s, x) => s + x.y, 0);
          return { threshold: t, n: sel.length, acc: sel.length ? +(c / sel.length).toFixed(4) : null, ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null, coverage: +(sel.length / rowsO.length).toFixed(4) };
        }),
      },
    };
  }

  // ── Home-win prob bands (fin[0] high → "Home win" bet, realized res==='H').
  //    Same for away (fin[2]) and draw (fin[1]) — these are just the
  //    per-class calibration of fin, i.e. P(class | p in band).
  {
    const cls = ["H", "D", "A"];
    derived.sideProbBands = {};
    for (let k = 0; k < 3; k++) {
      const rows = R.map(({ r }) => ({ p: r.fin[k], y: r.res === cls[k] ? 1 : 0, lg: r.lg, year: r.d.slice(0, 4) }));
      derived.sideProbBands[cls[k]] = {
        bands: summarizeGroups(groupBy(rows, (x) => bandOf(x.p, [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.8, 1.01]))),
        thresholds: [0.5, 0.55, 0.6, 0.65, 0.7].map((t) => {
          const sel = rows.filter((x) => x.p >= t);
          const c = sel.reduce((s, x) => s + x.y, 0);
          return { threshold: t, n: sel.length, acc: sel.length ? +(c / sel.length).toFixed(4) : null, ci95: sel.length ? wilsonCI(c, sel.length).map((x) => +x.toFixed(4)) : null, coverage: +(sel.length / rows.length).toFixed(4) };
        }),
      };
    }
  }

  out.derivedMarkets = derived;

  // ══════════════════════════════════════════════════════════════════
  // 3. Confidence stacking: grid search honest slices (n>=100)
  // ══════════════════════════════════════════════════════════════════
  const probThresholds = [0.55, 0.6, 0.65, 0.7];
  const gapBuckets = [
    ["any", -1e9, 1e9], ["gap<25", -1e9, 25], ["gap25-75", 25, 75],
    ["gap75-150", 75, 150], ["gap>=150", 150, 1e9],
  ];
  const leagueSets = {
    ALL: null,
    TOP5: ["E0", "E1", "SP1", "I1", "F1"],
    TOP1_each: null, // per-league handled separately
  };
  const grid = [];
  for (const t of probThresholds) {
    for (const { r, dv } of R) {
      if (dv.pickProb < t) continue;
      const cell = { t, lg: r.lg, pick: dv.pick, year: dv.year, favGap: dv.favGap, correct: dv.correct, p: dv.pickProb };
      grid.push(cell);
    }
  }
  function cellStats(cells) {
    const n = cells.length;
    if (n < 100) return null;
    const c = cells.reduce((s, x) => s + x.correct, 0);
    const ci = wilsonCI(c, n);
    return { n, acc: +(c / n).toFixed(4), ci95: [+ci[0].toFixed(4), +ci[1].toFixed(4)], meanP: +(cells.reduce((s, x) => s + x.p, 0) / n).toFixed(4) };
  }
  const cells = {};
  const addCell = (key, cell) => { (cells[key] = cells[key] || []).push(cell); };
  for (const c of grid) {
    addCell(`t${c.t}|lg${c.lg}`, c);
    addCell(`t${c.t}|pick${c.pick}`, c);
    addCell(`t${c.t}|lg${c.lg}|pick${c.pick}`, c);
    for (const [gn, glo, ghi] of gapBuckets) addCell(`t${c.t}|${gn}`, c);
    addCell(`t${c.t}|year${c.year}`, c);
    addCell(`t${c.t}|lg${c.lg}|year${c.year}`, c);
  }
  const cellResults = {};
  for (const [k, v] of Object.entries(cells)) {
    const s = cellStats(v);
    if (s) cellResults[k] = s;
  }
  // sort by accuracy desc, keep top 40 for the report (n>=100)
  const topCells = Object.entries(cellResults)
    .map(([k, v]) => ({ cell: k, ...v }))
    .sort((a, b) => b.acc - a.acc || b.n - a.n)
    .slice(0, 40);
  out.gridTopCells = topCells;
  out.gridCellCount = Object.keys(cellResults).length;

  // ══════════════════════════════════════════════════════════════════
  // 4. Period stability for the most promising slices.
  //    For each league with any t>=0.6 band n>=100, split by year.
  // ══════════════════════════════════════════════════════════════════
  const stability = {};
  const leaguesOfInterest = [...new Set(grid.filter((c) => c.t >= 0.6).map((c) => c.lg))];
  for (const lg of leaguesOfInterest) {
    for (const t of [0.6, 0.65, 0.7]) {
      const sel = grid.filter((c) => c.lg === lg && c.t === t);
      if (sel.length < 100) continue;
      const byYear = {};
      for (const c of sel) (byYear[c.year] = byYear[c.year] || []).push(c);
      stability[`${lg}|t${t}`] = {};
      for (const [y, cellsY] of Object.entries(byYear)) {
        const s = cellStats(cellsY);
        if (s) stability[`${lg}|t${t}`][y] = s;
      }
    }
  }
  out.periodStability = stability;

  // Global high-band stability too
  {
    const stab = {};
    for (const t of [0.6, 0.65, 0.7]) {
      const sel = grid.filter((c) => c.t === t);
      const byYear = {};
      for (const c of sel) (byYear[c.year] = byYear[c.year] || []).push(c);
      stab[`ALL|t${t}`] = {};
      for (const [y, cellsY] of Object.entries(byYear)) {
        const s = cellStats(cellsY);
        if (s) stab[`ALL|t${t}`][y] = s;
      }
    }
    out.periodStabilityGlobal = stab;
  }

  // Also: BTTS-No / OU-Under / DC stability by year at their best thresholds
  {
    const aux = {};
    const mk = (rows, name, t) => {
      const sel = rows.filter((x) => x.p >= t);
      const byYear = {};
      for (const x of sel) (byYear[x.year] = byYear[x.year] || []).push(x);
      aux[name] = {};
      for (const [y, xs] of Object.entries(byYear)) {
        const c = xs.reduce((s, x) => s + x.y, 0);
        if (xs.length >= 30) aux[name][y] = { n: xs.length, acc: +(c / xs.length).toFixed(4), ci95: wilsonCI(c, xs.length).map((v) => +v.toFixed(4)) };
      }
    };
    const bttsNoRows = R.map(({ r, bothScored }) => ({ p: 1 - r.bttsY, y: bothScored ? 0 : 1, year: r.d.slice(0, 4) }));
    const ouURows = R.map(({ r, over25 }) => ({ p: 1 - r.o25, y: over25 ? 0 : 1, year: r.d.slice(0, 4) }));
    mk(bttsNoRows, "BTTSno_p>=0.75", 0.75);
    mk(ouURows, "OUunder_p>=0.75", 0.75);
    // DC argmax rows need rebuild — reuse derived.dcArgmax? rebuild quickly:
    const dcRows = R.map(({ r }) => {
      const ps = dcOpts.map((o) => o.p(r));
      const bi = ps.indexOf(Math.max(...ps));
      return { p: ps[bi], y: dcOpts[bi].y(0, 0, r.res) ? 1 : 0, year: r.d.slice(0, 4) };
    });
    mk(dcRows, "DCargmax_p>=0.8", 0.8);
    out.periodStabilityAux = aux;
  }

  // ══════════════════════════════════════════════════════════════════
  // 5. The honest ceiling: best n>=100 cells across EVERYTHING.
  // ══════════════════════════════════════════════════════════════════
  const ceilingCandidates = [];
  // from grid
  for (const c of topCells) ceilingCandidates.push({ kind: "1x2", cell: c.cell, ...c });
  // from derived markets thresholds (n>=100)
  for (const [mkt, thrList] of Object.entries({
    DC1X: derived.dcThresholds["1X"], DCX2: derived.dcThresholds["X2"], DC12: derived.dcThresholds["12"],
    BTTSno: derived.bttsNo.thresholds, OUunder: derived.ou25.under.thresholds,
  })) {
    for (const t of thrList) {
      if (t.n >= 100 && t.acc != null) ceilingCandidates.push({ kind: mkt, cell: `p>=${t.threshold}`, n: t.n, acc: t.acc, ci95: t.ci95 });
    }
  }
  for (const side of ["Home", "Away"]) {
    for (const [t, s] of Object.entries(derived.dnb[side].thresholds)) {
      if (s.decidedN >= 100 && s.accDecided != null) ceilingCandidates.push({ kind: `DNB${side}`, cell: `p>=${t}`, n: s.decidedN, acc: s.accDecided, ci95: s.ciDecided, note: `pushes excluded; all-n=${s.n} accPushLoss=${s.accPushAsLoss}` });
      if (s.n >= 100) ceilingCandidates.push({ kind: `DNB${side}-pushAsLoss`, cell: `p>=${t}`, n: s.n, acc: s.accPushAsLoss, ci95: wilsonCI(Math.round(s.accPushAsLoss * s.n), s.n).map((x) => +x.toFixed(4)) });
    }
  }
  ceilingCandidates.sort((a, b) => b.acc - a.acc);
  out.ceilingTop = ceilingCandidates.slice(0, 30);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log(`[scan] wrote ${OUT}`);

  // ── Console summary ──
  console.log("\n=== 1X2 global bands (top) ===");
  for (const b of bandsGlobal.filter((x) => x.n > 0 && x.lo >= 0.55)) console.log(JSON.stringify(b));
  console.log("\n=== qualified 1X2 ===");
  for (const q of out.qualified1x2) console.log(JSON.stringify(q));
  console.log("\n=== DC argmax ===", JSON.stringify(derived.dcArgmax.overall), JSON.stringify(derived.dcArgmax.byBand));
  console.log("=== DC thresholds ===");
  for (const k of ["1X", "X2", "12"]) console.log(k, JSON.stringify(derived.dcThresholds[k]));
  console.log("\n=== BTTS No thresholds ===", JSON.stringify(derived.bttsNo.thresholds));
  console.log("=== OU Under thresholds ===", JSON.stringify(derived.ou25.under.thresholds));
  console.log("\n=== DNB Home bands (high) ===");
  for (const [k, v] of Object.entries(derived.dnb.Home.bands)) if (v.n >= 50 && parseFloat(k.split("-")[0]) >= 0.5) console.log(k, JSON.stringify(v));
  console.log("\n=== TOP 25 grid cells (n>=100) ===");
  for (const c of topCells.slice(0, 25)) console.log(JSON.stringify(c));
  console.log("\n=== CEILING TOP 15 ===");
  for (const c of out.ceilingTop.slice(0, 15)) console.log(JSON.stringify(c));
  console.log("\n=== period stability (ALL) ===", JSON.stringify(out.periodStabilityGlobal));
  console.log("=== period stability aux ===", JSON.stringify(out.periodStabilityAux));

  // ── Registry entries for the headline findings ──
  const regEntries = [];
  const q70 = out.qualified1x2.find((q) => q.threshold === 0.7);
  if (q70 && q70.n) {
    regEntries.push({
      experimentId: "EXP-ninety-pct-scan/1x2-highconf",
      runId: "run-ninety-pct-scan",
      modelVersion: "v2.0-meta-ensemble fin probs (production_v5)",
      market: "1X2-qualified",
      nMatches: records.length,
      featuresUsed: ["fin[3] post-recal 1X2 probs", "lg", "d"],
      trainPeriod: "n/a (walk-forward replay records)",
      validPeriod: "n/a",
      testPeriod: "2021-07-23→2026-05-24",
      competition: "association-football",
      metrics: { qualified1x2: out.qualified1x2, bands: bandsGlobal.filter((b) => b.n > 0) },
      baselineComparison: {},
      verdict: `Best 1X2 qualified acc ${q70.acc} at p>=0.7 (n=${q70.n}); see bands for full curve.`,
      notes: "Re-analysis of data/eval/replay-1x2-records.json — all subsets strictly out-of-sample.",
    });
  }
  const dcBest = Object.entries(derived.dcThresholds)
    .filter(([k]) => !k.includes("byLeague"))
    .flatMap(([k, list]) => list.map((t) => ({ mkt: k, ...t })))
    .filter((x) => x.n >= 100)
    .sort((a, b) => b.acc - a.acc)[0];
  if (dcBest) {
    regEntries.push({
      experimentId: "EXP-ninety-pct-scan/dc-best",
      runId: "run-ninety-pct-scan",
      modelVersion: "derived Double Chance from fin probs",
      market: "DC",
      nMatches: records.length,
      featuresUsed: ["fin[3]"],
      trainPeriod: "n/a", validPeriod: "n/a",
      testPeriod: "2021-07-23→2026-05-24",
      competition: "association-football",
      metrics: { bestThreshold: dcBest, allThresholds: Object.fromEntries(Object.entries(derived.dcThresholds).filter(([k]) => !k.includes("byLeague"))) },
      baselineComparison: {},
      verdict: `Best DC slice: ${dcBest.mkt} p>=${dcBest.threshold} → acc ${dcBest.acc} (n=${dcBest.n}).`,
      notes: "DC probs derived: 1X=h+d, X2=d+a, 12=h+a from post-recal fin.",
    });
  }
  const bt = derived.bttsNo.thresholds.filter((t) => t.n >= 100).sort((a, b) => b.acc - a.acc)[0];
  if (bt) {
    regEntries.push({
      experimentId: "EXP-ninety-pct-scan/bttsno-best",
      runId: "run-ninety-pct-scan",
      modelVersion: "v2.0-meta-ensemble bttsY → No = 1-bttsY",
      market: "BTTS-No",
      nMatches: records.length,
      featuresUsed: ["bttsY"],
      trainPeriod: "n/a", validPeriod: "n/a",
      testPeriod: "2021-07-23→2026-05-24",
      competition: "association-football",
      metrics: { bestThreshold: bt, all: derived.bttsNo.thresholds },
      baselineComparison: {},
      verdict: `BTTS-No best: p>=${bt.threshold} → acc ${bt.acc} (n=${bt.n}).`,
      notes: "y=1 iff NOT both teams scored.",
    });
  }
  const ou = derived.ou25.under.thresholds.filter((t) => t.n >= 100).sort((a, b) => b.acc - a.acc)[0];
  if (ou) {
    regEntries.push({
      experimentId: "EXP-ninety-pct-scan/ouunder-best",
      runId: "run-ninety-pct-scan",
      modelVersion: "v2.0-meta-ensemble o25 → Under = 1-o25",
      market: "OU2.5-Under",
      nMatches: records.length,
      featuresUsed: ["o25"],
      trainPeriod: "n/a", validPeriod: "n/a",
      testPeriod: "2021-07-23→2026-05-24",
      competition: "association-football",
      metrics: { bestThreshold: ou, all: derived.ou25.under.thresholds },
      baselineComparison: {},
      verdict: `OU Under best: p>=${ou.threshold} → acc ${ou.acc} (n=${ou.n}).`,
      notes: "y=1 iff total goals <= 2.5.",
    });
  }
  if (topCells.length) {
    regEntries.push({
      experimentId: "EXP-ninety-pct-scan/grid-top",
      runId: "run-ninety-pct-scan",
      modelVersion: "v2.0-meta-ensemble 1X2 grid slices",
      market: "1X2-qualified-grid",
      nMatches: records.length,
      featuresUsed: ["fin", "lg", "f[0] eloDiff", "d"],
      trainPeriod: "n/a", validPeriod: "n/a",
      testPeriod: "2021-07-23→2026-05-24",
      competition: "association-football",
      metrics: { topCells: topCells.slice(0, 15), gridCellCount: out.gridCellCount },
      baselineComparison: {},
      verdict: `Top grid cell: ${topCells[0].cell} → acc ${topCells[0].acc} (n=${topCells[0].n}, CI ${topCells[0].ci95}). Multiple-comparison risk flagged.`,
      notes: "Grid: prob threshold x league x pick x gap x year, min n>=100.",
    });
  }
  if (regEntries.length) registry.append(regEntries);
  console.log(`\n[scan] registered ${regEntries.length} entries`);
}

main();
