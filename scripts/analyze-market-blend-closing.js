#!/usr/bin/env node
/**
 * ODDLY — Blend-weight analysis vs CLOSING odds (football-data.co.uk backfill).
 *
 * The live-snapshot analysis (analyze-market-blend-live.js) had ~3 weeks of
 * opening odds and <150 decided samples per market → "insufficient data".
 * The CSV backfill (source='football-data-csv') now provides CLOSING 1X2 and
 * O/U 2.5 lines for ~27K fixtures (2021-07-23 → 2026-05-24) — the same window
 * covered by data/eval/replay-1x2-records.json (strict walk-forward model
 * predictions, NO market-odds blend applied — replay features have no
 * marketImplied* fields).
 *
 * For tuning the WEIGHT (not the price) closing lines are the right eval
 * target: they are the sharpest market price. Caveat: production blends
 * OPENING odds pre-refine; this harness blends the FINAL replay probs toward
 * CLOSING implied probs — a proxy, same as fit-market-odds-weight.js.
 *
 * Markets evaluated:
 *   1X2 — multiclass log-loss / Brier / accuracy on replay `fin` probs vs
 *         devigged closing match_result implied probs (book consensus).
 *   OU2.5 — binary log-loss on replay `o25` vs devigged closing
 *         over_under_2.5 implied over prob.
 *   (BTTS/DC/DNB/etc have no CSV odds → not evaluable here.)
 *
 * Bookmaker handling: devig per bookmaker, then equal-weight average of
 * implied probs across books with a COMPLETE selection set (match_result
 * needs home+draw+away; over_under_2.5 needs over+under). market_avg /
 * market_max aggregates are excluded (they are derived, not independent
 * prices). A betfair_exch-only subset is also reported for 1X2.
 *
 * Chronological 70/30 split: grid w ∈ [0,1] step 0.05 fit on the fit portion
 * by log-loss, honest metrics reported on the held-out tail for w=0,
 * current default, and w*.
 *
 * REPORT ONLY — does not modify DB or code.
 *
 * Usage: node scripts/analyze-market-blend-closing.js [--fit-frac 0.7]
 */

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const ROOT = path.join(__dirname, "..");
for (const line of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

const REC_PATH = path.join(ROOT, "data", "eval", "replay-1x2-records.json");
const args = process.argv.slice(2);
const fitFrac = args.includes("--fit-frac") ? parseFloat(args[args.indexOf("--fit-frac") + 1]) : 0.7;

const LEAGUE_NAME = {
  E0: "Premier League", E1: "Championship", E2: "League One", E3: "League Two",
  SC0: "Scottish Premiership", D1: "Bundesliga", D2: "2. Bundesliga",
  I1: "Serie A", I2: "Serie B", SP1: "La Liga", SP2: "LaLiga2",
  F1: "Ligue 1", F2: "Ligue 2", N1: "Eredivisie", P1: "Primeira Liga",
  T1: "Super Lig", B1: "Belgian Pro League",
};

const YIDX = { H: 0, D: 1, A: 2 };
const CLIP = 1e-6;
const r6 = (v) => +v.toFixed(6);

function loglossBinary(p, y) {
  p = Math.min(Math.max(p, CLIP), 1 - CLIP);
  return -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
}
function evalBinary(rows, probFn) {
  let ll = 0, br = 0, correct = 0;
  for (const r of rows) {
    const p = probFn(r);
    const y = r.y;
    ll += loglossBinary(p, y);
    br += (p - y) * (p - y);
    if ((p >= 0.5 ? 1 : 0) === y) correct++;
  }
  const n = rows.length || 1;
  return { n: rows.length, acc: r6(correct / n), logloss: r6(ll / n), brier: r6(br / n) };
}
function eval1x2(recs, probFn) {
  // probFn → [pH,pD,pA]
  let ll = 0, br = 0, correct = 0;
  for (const r of recs) {
    const q = probFn(r).map((v) => Math.min(Math.max(v, CLIP), 1));
    const y = YIDX[r.res];
    let bi = q[0] >= q[1] && q[0] >= q[2] ? 0 : q[1] >= q[2] ? 1 : 2;
    if (bi === y) correct++;
    for (let k = 0; k < 3; k++) {
      const yy = k === y ? 1 : 0;
      br += (q[k] - yy) * (q[k] - yy);
      ll += -(yy * Math.log(Math.max(q[k], CLIP)) + (1 - yy) * Math.log(Math.max(1 - q[k], CLIP)));
    }
  }
  const n = recs.length || 1;
  return { n: recs.length, acc: r6(correct / n), logloss: r6(ll / n), brier: r6(br / n) };
}

// Devig per (fixture, market, bookmaker); keep only books with the full
// selection set; then equal-weight average implied prob across books.
// Returns rows: {fixture_id, market, selection, p, nbooks}
const DEVIG_SQL = `
WITH base AS (
  SELECT fixture_id, market, selection, bookmaker, odds::float AS odds
  FROM odds_snapshots
  WHERE source = 'football-data-csv'
    AND fixture_id = ANY($1::uuid[])
    AND market IN ('match_result','over_under_2.5')
    AND selection IN ('home','draw','away','over','under')
    AND bookmaker <> ALL($2::text[])
    AND odds IS NOT NULL AND odds::float > 1.0
),
inv AS (SELECT *, 1.0/odds AS inv FROM base),
tot AS (
  SELECT fixture_id, market, bookmaker, sum(inv) AS s, count(*) AS c
  FROM inv GROUP BY 1,2,3
),
comp AS (
  SELECT * FROM tot
  WHERE (market='match_result' AND c=3) OR (market='over_under_2.5' AND c=2)
),
d AS (
  SELECT i.fixture_id, i.market, i.selection, i.bookmaker, i.inv/t.s AS p
  FROM inv i JOIN comp t USING (fixture_id, market, bookmaker)
)
SELECT fixture_id, market, selection, avg(p) AS p, count(DISTINCT bookmaker) AS nbooks
FROM d GROUP BY 1,2,3`;

// Same but restricted to a single bookmaker (no averaging).
const DEVIG_ONE_SQL = DEVIG_SQL.replace(
  "AND bookmaker <> ALL($2::text[])",
  "AND bookmaker <> ALL($2::text[]) AND bookmaker = $3"
);

(async () => {
  const data = JSON.parse(fs.readFileSync(REC_PATH, "utf8"));
  const records = data.records;
  console.log(`[blend-closing] replay records: ${records.length}`);

  const client = new Client({
    host: process.env.SUPABASE_POOLER_HOST,
    port: 5432,
    user: `postgres.${process.env.SUPABASE_PROJECT_REF}`,
    password: process.env.SUPABASE_DB_PASSWORD,
    database: "postgres",
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  const { rows: leagues } = await client.query("SELECT id, name FROM leagues");
  const idByName = {};
  for (const l of leagues) idByName[String(l.name).toLowerCase()] = l.id;
  const leagueIdByCode = {};
  for (const [code, name] of Object.entries(LEAGUE_NAME)) {
    const id = idByName[String(name).toLowerCase()];
    if (id) leagueIdByCode[code] = id;
  }
  console.log(`[blend-closing] league codes mapped: ${Object.keys(leagueIdByCode).length}/${Object.keys(LEAGUE_NAME).length}`);

  const leagueIds = Object.values(leagueIdByCode);
  const { rows: fixtures } = await client.query(
    `SELECT id, league_id, kickoff_time, home_score, away_score
     FROM fixtures
     WHERE status = 'finished' AND home_score IS NOT NULL AND away_score IS NOT NULL
       AND league_id = ANY($1::uuid[])`,
    [leagueIds]
  );
  console.log(`[blend-closing] finished fixtures in mapped leagues: ${fixtures.length}`);

  const fixtureKickoff = new Map();
  const byKeyExact = new Map();
  const byKeyWide = new Map();
  const push = (m, k, id) => { if (!m.has(k)) m.set(k, []); m.get(k).push(id); };
  for (const f of fixtures) {
    const d = new Date(f.kickoff_time);
    const dateStr = d.toISOString().slice(0, 10);
    fixtureKickoff.set(f.id, f.kickoff_time);
    push(byKeyExact, `${f.league_id}|${dateStr}|${f.home_score}|${f.away_score}`, f.id);
    for (const off of [-1, 0, 1]) {
      const dd = new Date(d.getTime() + off * 86400000).toISOString().slice(0, 10);
      push(byKeyWide, `${f.league_id}|${dd}|${f.home_score}|${f.away_score}`, f.id);
    }
  }

  let matched = 0, noFixture = 0, ambiguous = 0, noLeague = 0;
  const matchedRecs = [];
  for (const r of records) {
    const lid = leagueIdByCode[r.lg];
    if (!lid) { noLeague++; continue; }
    let cands = byKeyExact.get(`${lid}|${r.d}|${r.hs}|${r.as}`) || [];
    if (cands.length === 0) cands = byKeyWide.get(`${lid}|${r.d}|${r.hs}|${r.as}`) || [];
    const uniq = [...new Set(cands)];
    if (uniq.length === 0) { noFixture++; continue; }
    if (uniq.length > 1) { ambiguous++; continue; }
    matchedRecs.push({ r, fixtureId: uniq[0] });
    matched++;
  }
  console.log(`[blend-closing] matched=${matched} noFixture=${noFixture} ambiguous=${ambiguous} unmappedLeague=${noLeague}`);

  const fixtureIds = [...new Set(matchedRecs.map((m) => m.fixtureId))];
  const AGG = ["market_avg", "market_max"];

  async function fetchImplied(bookFilter) {
    // bookFilter: null → consensus across all non-aggregate books; else single bookmaker
    const params = bookFilter ? [fixtureIds, AGG, bookFilter] : [fixtureIds, AGG];
    const sql = bookFilter ? DEVIG_ONE_SQL : DEVIG_SQL;
    const { rows } = await client.query(sql, params);
    // key: fixture|market|selection → p ; also track nbooks per fixture|market
    const p = new Map(), nb = new Map();
    for (const r of rows) {
      p.set(`${r.fixture_id}|${r.market}|${r.selection}`, +r.p);
      const k = `${r.fixture_id}|${r.market}`;
      nb.set(k, Math.max(nb.get(k) || 0, +r.nbooks));
    }
    return { p, nb };
  }

  console.log("[blend-closing] fetching consensus implied probs (all non-agg books)...");
  const cons = await fetchImplied(null);
  console.log(`[blend-closing] consensus odds rows: ${cons.p.size}`);
  console.log("[blend-closing] fetching betfair_exch implied probs...");
  const bfe = await fetchImplied("betfair_exch");
  console.log(`[blend-closing] betfair_exch odds rows: ${bfe.p.size}`);
  await client.end();

  function buildSets(implied) {
    const x2 = [], ou = [];
    for (const m of matchedRecs) {
      const { r, fixtureId } = m;
      const ph = implied.p.get(`${fixtureId}|match_result|home`);
      const pd = implied.p.get(`${fixtureId}|match_result|draw`);
      const pa = implied.p.get(`${fixtureId}|match_result|away`);
      if (ph != null && pd != null && pa != null) {
        const t = ph + pd + pa || 1;
        x2.push({ r, market: { home: ph / t, draw: pd / t, away: pa / t } });
      }
      const po = implied.p.get(`${fixtureId}|over_under_2.5|over`);
      const pu = implied.p.get(`${fixtureId}|over_under_2.5|under`);
      if (po != null && pu != null) {
        const t2 = po + pu || 1;
        ou.push({ r, marketOver: po / t2, nbooks: implied.nb.get(`${fixtureId}|over_under_2.5`) || 0 });
      }
    }
    return { x2, ou };
  }

  function report1x2(name, set) {
    console.log(`\n===== 1X2 — ${name} — usable fixtures: ${set.length} =====`);
    if (!set.length) return null;
    set.sort((a, b) => (a.r.d < b.r.d ? -1 : a.r.d > b.r.d ? 1 : a.r.i - b.r.i));
    const split = Math.floor(set.length * fitFrac);
    const fitSet = set.slice(0, split), tailSet = set.slice(split);
    const blendFn = (w) => (u) => {
      const f = u.r.fin;
      const raw = [
        (1 - w) * f[0] + w * u.market.home,
        (1 - w) * f[1] + w * u.market.draw,
        (1 - w) * f[2] + w * u.market.away,
      ];
      const t = raw[0] + raw[1] + raw[2] || 1;
      return [raw[0] / t, raw[1] / t, raw[2] / t];
    };
    const modelFn = (u) => {
      const f = u.r.fin, t = f[0] + f[1] + f[2] || 1;
      return [f[0] / t, f[1] / t, f[2] / t];
    };
    const mktFn = (u) => [u.market.home, u.market.draw, u.market.away];

    console.log("  FULL pure model:        ", eval1x2(set, modelFn));
    console.log("  FULL market alone:      ", eval1x2(set, mktFn));
    // grid on fit portion
    const grid = [];
    for (let w = 0; w <= 1.0001; w += 0.05) {
      const e = eval1x2(fitSet, blendFn(+w.toFixed(2)));
      grid.push({ w: +w.toFixed(2), ...e });
    }
    grid.sort((a, b) => a.logloss - b.logloss || b.acc - a.acc);
    const wStar = grid[0].w;
    console.log(`  fit n=${fitSet.length} tail n=${tailSet.length}; w*=${wStar} (fit mcLL=${grid[0].logloss})`);
    console.log("  -- full-sample weight curve (context) --");
    for (const g of grid.sort((a, b) => a.w - b.w)) {
      const e = eval1x2(set, blendFn(g.w));
      console.log(`    w=${g.w.toFixed(2)} acc=${(e.acc * 100).toFixed(2)}% mcLL=${e.logloss} brier=${e.brier}`);
    }
    console.log("  -- held-out tail --");
    for (const [label, w] of [["pure_model_w0", 0], ["current_default_w0.15", 0.15], ["recommended", wStar]]) {
      const e = eval1x2(tailSet, blendFn(w));
      console.log(`    TAIL ${label.padEnd(22)} acc=${(e.acc * 100).toFixed(2)}% mcLL=${e.logloss} brier=${e.brier}`);
    }
    const tailRec = eval1x2(tailSet, blendFn(wStar));
    const tailPure = eval1x2(tailSet, blendFn(0));
    const better = tailRec.logloss < tailPure.logloss ||
      (Math.abs(tailRec.logloss - tailPure.logloss) < 1e-9 && tailRec.acc > tailPure.acc);
    console.log(`  → RESULT: ${better ? "blend_improves" : "no_improvement"}; recommended w≈${wStar}`);
    return { name, n: set.length, wStar, better, tailRec, tailPure };
  }

  function reportOU(name, set) {
    console.log(`\n===== OU 2.5 — ${name} — usable rows: ${set.length} =====`);
    if (!set.length) return null;
    set.sort((a, b) => (a.r.d < b.r.d ? -1 : a.r.d > b.r.d ? 1 : a.r.i - b.r.i));
    const split = Math.floor(set.length * fitFrac);
    const fitSet = set.slice(0, split), tailSet = set.slice(split);
    const yOf = (u) => (u.r.hs + u.r.as > 2.5 ? 1 : 0);
    const rows = set.map((u) => ({ y: yOf(u), mp: Math.min(Math.max(u.r.o25, CLIP), 1 - CLIP), imp: u.marketOver }));
    const fitRows = fitSet.map((u) => ({ y: yOf(u), mp: Math.min(Math.max(u.r.o25, CLIP), 1 - CLIP), imp: u.marketOver }));
    const tailRows = tailSet.map((u) => ({ y: yOf(u), mp: Math.min(Math.max(u.r.o25, CLIP), 1 - CLIP), imp: u.marketOver }));

    console.log("  FULL model-alone: ", evalBinary(rows, (r) => r.mp));
    console.log("  FULL market-alone:", evalBinary(rows, (r) => r.imp));
    const grid = [];
    for (let w = 0; w <= 1.0001; w += 0.05) {
      const e = evalBinary(fitRows, (r) => Math.min(Math.max((1 - w) * r.mp + w * r.imp, CLIP), 1 - CLIP));
      grid.push({ w: +w.toFixed(2), ...e });
    }
    grid.sort((a, b) => a.logloss - b.logloss || b.acc - a.acc);
    const wStar = grid[0].w;
    console.log(`  fit n=${fitRows.length} tail n=${tailRows.length}; w*=${wStar} (fit LL=${grid[0].logloss})`);
    console.log("  -- full-sample weight curve --");
    for (const g of grid.sort((a, b) => a.w - b.w)) {
      const e = evalBinary(rows, (r) => Math.min(Math.max((1 - g.w) * r.mp + g.w * r.imp, CLIP), 1 - CLIP));
      console.log(`    w=${g.w.toFixed(2)} acc=${(e.acc * 100).toFixed(2)}% logloss=${e.logloss} brier=${e.brier}`);
    }
    console.log("  -- held-out tail --");
    const tailOut = {};
    for (const [label, w] of [["pure_model_w0", 0], ["current_default_w0", 0], ["recommended", wStar]]) {
      const e = evalBinary(tailRows, (r) => Math.min(Math.max((1 - w) * r.mp + w * r.imp, CLIP), 1 - CLIP));
      tailOut[label] = e;
      console.log(`    TAIL ${label.padEnd(22)} acc=${(e.acc * 100).toFixed(2)}% logloss=${e.logloss} brier=${e.brier}`);
    }
    const better = tailOut.recommended.logloss < tailOut.pure_model_w0.logloss;
    console.log(`  → RESULT: ${better ? "blend_improves" : "no_improvement"}; recommended w≈${wStar}`);
    return { name, n: set.length, wStar, better, tail: tailOut };
  }

  const consSets = buildSets(cons);
  const bfeSets = buildSets(bfe);

  const results = [];
  results.push(report1x2("1X2 consensus (all non-agg books)", consSets.x2));
  results.push(reportOU("OU2.5 consensus (all non-agg books)", consSets.ou));
  results.push(report1x2("1X2 betfair_exch only", bfeSets.x2));
  results.push(reportOU("OU2.5 betfair_exch only", bfeSets.ou));

  console.log("\n===== SUMMARY =====");
  for (const r of results) {
    if (r) console.log(`  ${r.name}: n=${r.n} w*=${r.wStar} ${r.better ? "IMPROVES" : "no improvement"}`);
  }
  console.log("\nNOTE: report only. Production blends OPENING odds pre-refine; this evaluates");
  console.log("FINAL replay probs vs CLOSING implied probs — a proxy for the weight question.");
})().catch((e) => { console.error(e); process.exit(1); });
