#!/usr/bin/env node
/**
 * ODDLY — Live settled-data analysis of the market-odds blend weight.
 *
 * Reads settled `predictions` rows (result correct/wrong) that carry
 * market_odds_snapshot + ensemble_outputs.models.marketOdds, joins fixtures
 * for scorelines, and measures per market:
 *   (a) model-alone accuracy / Brier / log-loss
 *   (b) market-implied-alone accuracy / Brier / log-loss
 *   (c) current blend (w = stored weight) and a grid of alternative weights
 *   (d) whether |model − implied| edge magnitude predicts correctness
 *
 * REPORT ONLY — does not modify DB or code.
 *
 * Usage: node scripts/analyze-market-blend-live.js
 */

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const ROOT = path.join(__dirname, "..");
for (const line of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

const CLIP = 1e-6;
const r6 = (v) => +v.toFixed(6);

function loglossBinary(p, y) {
  p = Math.min(Math.max(p, CLIP), 1 - CLIP);
  return -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
}
function brierBinary(p, y) {
  return (p - y) * (p - y);
}
function evalBinary(rows, probFn) {
  // rows: [{y, ...}] probFn(row) -> P(y=1)
  let ll = 0, br = 0, correct = 0;
  for (const r of rows) {
    const p = probFn(r);
    const y = r.y;
    ll += loglossBinary(p, y);
    br += brierBinary(p, y);
    if ((p >= 0.5 ? 1 : 0) === y) correct++;
  }
  const n = rows.length || 1;
  return { n: rows.length, acc: r6(correct / n), logloss: r6(ll / n), brier: r6(br / n) };
}
const YIDX = { home: 0, draw: 1, away: 2 };
function eval1x2(fixtures, probFn) {
  // fixtures: [{y:0|1|2, probs:{home,draw,away}}]
  let ll = 0, br = 0, correct = 0;
  for (const f of fixtures) {
    const q = probFn(f);
    const keys = ["home", "draw", "away"];
    const p = keys.map((k) => Math.min(Math.max(q[k], CLIP), 1));
    const y = f.y;
    let bi = p[0] >= p[1] && p[0] >= p[2] ? 0 : p[1] >= p[2] ? 1 : 2;
    if (bi === y) correct++;
    for (let k = 0; k < 3; k++) {
      const yy = k === y ? 1 : 0;
      br += (p[k] - yy) * (p[k] - yy);
      ll += -(yy * Math.log(Math.max(p[k], CLIP)) + (1 - yy) * Math.log(Math.max(1 - p[k], CLIP)));
    }
  }
  const n = fixtures.length || 1;
  return { n: fixtures.length, acc: r6(correct / n), logloss: r6(ll / n), brier: r6(br / n) };
}

(async () => {
  const client = new Client({
    host: process.env.SUPABASE_POOLER_HOST,
    port: 5432,
    user: `postgres.${process.env.SUPABASE_PROJECT_REF}`,
    password: process.env.SUPABASE_DB_PASSWORD,
    database: "postgres",
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  // ── Sample snapshot structure ──
  const sample = await client.query(
    `SELECT market_odds_snapshot FROM predictions
     WHERE market_odds_snapshot IS NOT NULL AND result IN ('correct','wrong')
     LIMIT 1`
  );
  console.log("=== SAMPLE market_odds_snapshot ===");
  console.log(JSON.stringify(sample.rows[0]?.market_odds_snapshot, null, 1));

  // ── Pull all decided predictions with snapshots + fixture scores ──
  const { rows } = await client.query(
    `SELECT p.fixture_id, p.market, p.selection, p.model_probability::float AS model_probability,
            p.result, p.market_odds_snapshot AS snap,
            p.ensemble_outputs->'models'->'marketOdds' AS mo,
            f.home_score, f.away_score, f.kickoff_time
     FROM predictions p
     JOIN fixtures f ON f.id = p.fixture_id
     WHERE p.result IN ('correct','wrong')
       AND p.market_odds_snapshot IS NOT NULL
       AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL`
  );
  console.log(`\n=== settled rows with snapshot: ${rows.length} ===`);

  // ── 1X2 analysis (per fixture) ──
  const byFix = new Map();
  for (const r of rows) {
    if (r.market !== "1X2") continue;
    if (!byFix.has(r.fixture_id)) byFix.set(r.fixture_id, {});
    byFix.get(r.fixture_id)[r.selection] = r;
  }
  const fx1x2 = [];
  for (const [fid, sels] of byFix) {
    const h = sels.home, d = sels.draw, a = sels.away;
    if (!h || !d || !a) continue;
    const snap = h.snap || d.snap || a.snap;
    const mo = h.mo;
    if (!snap || snap.impliedHome == null || !mo || !mo.blended) continue;
    const w = typeof mo.weight === "number" ? mo.weight : 0.15;
    // Invert blend: blended = (1-w)*model + w*implied (sums stay ~1).
    const inv = (b, im) => (w > 0 && w < 1 ? (b - w * im) / (1 - w) : b);
    const model = {
      home: inv(mo.blended.home, mo.implied.home),
      draw: inv(mo.blended.draw, mo.implied.draw),
      away: inv(mo.blended.away, mo.implied.away),
    };
    const hs = h.home_score, as = h.away_score;
    const y = hs > as ? 0 : hs === as ? 1 : 2;
    fx1x2.push({
      fid,
      y,
      model,           // pre-blend model probs (reconstructed)
      implied: { home: mo.implied.home, draw: mo.implied.draw, away: mo.implied.away },
      blended: { home: mo.blended.home, draw: mo.blended.draw, away: mo.blended.away },
      // final stored probs (post refine+recal) — production-visible output
      final: { home: h.model_probability, draw: d.model_probability, away: a.model_probability },
      w,
    });
  }
  console.log(`\n=== 1X2 fixtures usable: ${fx1x2.length} ===`);
  if (fx1x2.length) {
    console.log("model-alone (pre-blend, reconstructed):", eval1x2(fx1x2, (f) => f.model));
    console.log("market-implied alone:                ", eval1x2(fx1x2, (f) => f.implied));
    console.log("current blend (stored w, pre-refine):", eval1x2(fx1x2, (f) => f.blended));
    console.log("final stored probs (prod output):    ", eval1x2(fx1x2, (f) => f.final));
    console.log("\n-- weight grid on reconstructed model probs (pre-refine proxy) --");
    for (let w = 0; w <= 1.0001; w += 0.1) {
      const e = eval1x2(fx1x2, (f) => {
        const keys = ["home", "draw", "away"];
        const raw = keys.map((k) => (1 - w) * f.model[k] + w * f.implied[k]);
        const t = raw[0] + raw[1] + raw[2] || 1;
        return { home: raw[0] / t, draw: raw[1] / t, away: raw[2] / t };
      });
      console.log(`  w=${w.toFixed(1)} acc=${(e.acc * 100).toFixed(2)}% mcLL~=${e.logloss} brier=${e.brier}`);
    }
    // Edge analysis: does |model_pick - implied_pick| predict correctness?
    console.log("\n-- edge buckets (final probs, top pick) --");
    const buckets = [[0, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 1]];
    for (const [lo, hi] of buckets) {
      const sub = fx1x2.filter((f) => {
        const keys = ["home", "draw", "away"];
        let bi = 0;
        keys.forEach((k, i) => { if (f.final[k] > f.final[keys[bi]]) bi = i; });
        const edge = Math.abs(f.final[keys[bi]] - f.implied[keys[bi]]);
        return edge >= lo && edge < hi;
      });
      if (!sub.length) continue;
      const e = eval1x2(sub, (f) => f.final);
      console.log(`  |edge| [${lo},${hi}): n=${sub.length} acc=${(e.acc * 100).toFixed(1)}%`);
    }
  }

  // ── Binary markets with derivable market-implied prob ──
  // OU: snap.totals[line].over/.under  |  DC/DNB: derived from 1X2 implied.
  function impliedFor(r) {
    const snap = r.snap || {};
    const sel = r.selection;
    if (r.market === "OU") {
      const m = sel.match(/^(over|under)_([0-9.]+)$/);
      if (!m) return null;
      const line = m[2];
      const t = snap.totals && snap.totals[line];
      if (!t) return null;
      return m[1] === "over" ? t.over : t.under;
    }
    const ih = snap.impliedHome, id = snap.impliedDraw, ia = snap.impliedAway;
    if (ih == null || id == null || ia == null) return null;
    const sum3 = ih + id + ia || 1;
    const H = ih / sum3, D = id / sum3, A = ia / sum3;
    if (r.market === "DC") {
      if (sel === "1x") return H + D;
      if (sel === "x2") return D + A;
      if (sel === "12") return H + A;
      return null;
    }
    if (r.market === "DNB") {
      const den = H + A;
      if (sel === "home") return den > 0 ? H / den : null;
      if (sel === "away") return den > 0 ? A / den : null;
      return null;
    }
    return null;
  }

  const binGroups = new Map();
  for (const r of rows) {
    if (r.market === "1X2") continue;
    const imp = impliedFor(r);
    if (imp == null) continue;
    const key = r.market;
    if (!binGroups.has(key)) binGroups.set(key, []);
    binGroups.get(key).push({
      y: r.result === "correct" ? 1 : 0,
      modelP: r.model_probability,
      impliedP: imp,
      sel: r.selection,
    });
  }

  for (const [market, recs] of binGroups) {
    console.log(`\n=== ${market} (binary, implied derivable) n=${recs.length} ===`);
    console.log("  model-alone: ", evalBinary(recs, (r) => r.modelP));
    console.log("  market-alone:", evalBinary(recs, (r) => r.impliedP));
    console.log("  -- blend grid (final model prob proxy) --");
    let best = null;
    for (let w = 0; w <= 1.0001; w += 0.1) {
      const e = evalBinary(recs, (r) => Math.min(Math.max((1 - w) * r.modelP + w * r.impliedP, CLIP), 1 - CLIP));
      console.log(`    w=${w.toFixed(1)} acc=${(e.acc * 100).toFixed(2)}% logloss=${e.logloss} brier=${e.brier}`);
      if (!best || e.logloss < best.e.logloss) best = { w, e };
    }
    console.log(`    → best w≈${best.w} logloss=${best.e.logloss}`);
  }

  // Markets with snapshot but NO derivable implied prob — report counts only.
  const noImp = new Map();
  for (const r of rows) {
    if (r.market === "1X2") continue;
    if (impliedFor(r) == null) {
      noImp.set(r.market, (noImp.get(r.market) || 0) + 1);
    }
  }
  console.log("\n=== markets w/o derivable market-implied prob ===");
  for (const [m, n] of [...noImp.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${m}: ${n} decided rows`);
  }

  await client.end();
})().catch((e) => { console.error(e); process.exit(1); });
