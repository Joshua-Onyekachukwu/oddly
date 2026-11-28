#!/usr/bin/env node
/**
 * Ticket-of-the-Day season simulation on walk-forward replay records.
 *
 * Input: data/eval/replay-1x2-records.json — 27,314 fixtures predicted
 * strictly chronologically (no leakage). Per record we derive leg
 * candidates: 1X2 argmax, BTTS (yes/no), O/U 2.5 (over/under).
 *
 * For each calendar day we greedily build the highest-probability
 * ticket (2-4 legs, unique fixtures, <=2 legs per league) and test
 * thresholds. Two payout models:
 *   - FIXED_2_0: every ticket pays 2.0 (user's premise — optimistic,
 *     assumes bookmaker offers 2.0 on high-prob legs)
 *   - FAIR: leg odds = 1/modelProb (zero margin) — reveals whether the
 *     model's probabilities beat a perfectly efficient market
 *
 * Also emits a calibration table: bucketed model prob vs actual win
 * frequency per market — the key diagnostic for whether the 78% bar
 * means anything.
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "data", "eval", "replay-1x2-records.json");
const records = JSON.parse(fs.readFileSync(FILE, "utf8")).records;

// ── Leg extraction ──────────────────────────────────────────────────
const ALLOWED_MKTS = (process.env.MKTS || "1x2,btts,ou").split(",");

function legsFor(r) {
  const legs = [];
  const [h, d, a] = r.fin;
  const idx = h >= d && h >= a ? 0 : d >= a ? 1 : 2;
  const probs = [h, d, a];
  const sels = ["home", "draw", "away"];
  const resMap = { H: "home", D: "draw", A: "away" };
  if (ALLOWED_MKTS.includes("1x2")) legs.push({
    fixture: `${r.lg}|${r.d}|${r.i}`, league: r.lg, market: "1x2",
    sel: sels[idx], prob: probs[idx],
    hit: resMap[r.res] === sels[idx],
  });
  if (ALLOWED_MKTS.includes("btts")) {
  const by = r.bttsY >= 0.5 ? "yes" : "no";
  const bp = Math.max(r.bttsY, 1 - r.bttsY);
  legs.push({
    fixture: `${r.lg}|${r.d}|${r.i}`, league: r.lg, market: "btts",
    sel: by, prob: bp,
    hit: (r.hs > 0 && r.as > 0) === (by === "yes"),
  });}
  if (ALLOWED_MKTS.includes("ou")) {
  const ov = r.o25 >= 0.5 ? "over" : "under";
  const op = Math.max(r.o25, 1 - r.o25);
  legs.push({
    fixture: `${r.lg}|${r.d}|${r.i}`, league: r.lg, market: "ou",
    sel: ov, prob: op,
    hit: (r.hs + r.as > 2.5) === (ov === "over"),
  });}
  return legs;
}

// ── Build per-day candidates ────────────────────────────────────────
const byDay = new Map();
for (const r of records) {
  if (!byDay.has(r.d)) byDay.set(r.d, []);
  byDay.get(r.d).push(...legsFor(r));
}
for (const legs of byDay.values()) legs.sort((x, y) => y.prob - x.prob);

const days = [...byDay.keys()].sort();
console.log(`Loaded ${records.length} matches across ${days.length} days (${days[0]} → ${days[days.length-1]})`);

// ── Ticket builder: max-prob ticket under constraints ───────────────
function buildTicket(dayLegs, minCombinedProb, maxLegs = 4, maxPerLeague = 2) {
  const usedFx = new Set(), leagueCount = new Map();
  const picked = [];
  let cp = 1;
  for (const l of dayLegs) {
    if (picked.length >= maxLegs) break;
    if (usedFx.has(l.fixture)) continue;
    if ((leagueCount.get(l.league) || 0) >= maxPerLeague) continue;
    const ncp = cp * l.prob;
    if (ncp < minCombinedProb && picked.length >= 1) {
      // adding this leg would drop below bar — since sorted desc,
      // remaining legs are weaker; stop
      break;
    }
    picked.push(l);
    usedFx.add(l.fixture);
    leagueCount.set(l.league, (leagueCount.get(l.league) || 0) + 1);
    cp = ncp;
    if (cp < minCombinedProb) break;
  }
  if (picked.length < 2 || cp < minCombinedProb) return null;
  return { legs: picked, combinedProb: cp, hit: picked.every((l) => l.hit) };
}

// ── Calibration table ───────────────────────────────────────────────
console.log("\n=== CALIBRATION: model prob bucket → actual win rate ===");
const buckets = [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1.01]];
const allLegs = [];
for (const legs of byDay.values()) allLegs.push(...legs);
for (const [mkt, label] of [["1x2", "1X2"], ["btts", "BTTS"], ["ou", "O/U2.5"], [null, "ALL"]]) {
  const pool = mkt ? allLegs.filter((l) => l.market === mkt) : allLegs;
  const line = [`${label.padEnd(7)}`];
  for (const [lo, hi] of buckets) {
    const sub = pool.filter((l) => l.prob >= lo && l.prob < hi);
    if (!sub.length) { line.push(`${(lo * 100).toFixed(0)}-${(hi * 100).toFixed(0)}%:  n/a`); continue; }
    const wr = sub.filter((l) => l.hit).length / sub.length;
    line.push(`${(lo * 100).toFixed(0)}-${(hi * 100).toFixed(0)}%: ${(wr * 100).toFixed(1)}% (n=${sub.length})`);
  }
  console.log(line.join("  "));
}

// ── Season simulation per threshold ─────────────────────────────────
function simulate(minProb, payoutMode) {
  // payoutMode: 'fixed2' | 'fair'
  const monthly = new Map(); // YYYY-MM -> {days, hits, flatPnL, compFinal}
  const tickets = [];
  for (const d of days) {
    const t = buildTicket(byDay.get(d), minProb);
    if (!t) continue;
    const month = d.slice(0, 7);
    if (!monthly.has(month)) monthly.set(month, { days: 0, hits: 0, flatPnL: 0, T: 1000, S: 1000 });
    const m = monthly.get(month);
    m.days++;
    m.hits += t.hit ? 1 : 0;
    // odds: fixed 2.0 or fair = 1/combinedProb per leg product
    const odds = payoutMode === "fixed2" ? 2.0 : 1 / t.combinedProb;
    // flat: +1000 stake each ticket day
    m.flatPnL += t.hit ? 1000 * (odds - 1) : -1000;
    // compound: all-in roll, restart 1000 on loss
    const win = t.hit;
    m.T += win ? m.S * (odds - 1) : -m.S;
    m.S = win ? m.S * odds : Math.min(1000, Math.max(0, m.T));
    if (m.S < 50) m.S = 0;
    tickets.push({ d, ...t, odds });
  }
  return { monthly, tickets };
}

const THRESHOLDS = [0.7, 0.75, 0.78, 0.82, 0.85];
for (const mode of ["fixed2", "fair"]) {
  console.log(`\n=== SIMULATION — payout=${mode === "fixed2" ? "fixed 2.0 odds" : "fair odds (1/combinedProb, zero margin)"} ===`);
  for (const th of THRESHOLDS) {
    const { monthly, tickets } = simulate(th, mode);
    const totDays = tickets.length, totHits = tickets.filter((t) => t.hit).length;
    const hitRate = totDays ? totHits / totDays : 0;
    const months = [...monthly.entries()].sort();
    const avgDays = months.length ? totDays / months.length : 0;
    const flatTotal = months.reduce((s, [, m]) => s + m.flatPnL, 0);
    const compFinals = months.map(([, m]) => m.T);
    const compMean = compFinals.reduce((a, b) => a + b, 0) / (compFinals.length || 1);
    const compWin = compFinals.filter((t) => t > 1000).length / (compFinals.length || 1);
    const flatWin = months.filter(([, m]) => m.flatPnL > 0).length / (months.length || 1);
    console.log(
      `thr=${th}  tickets=${totDays} (${avgDays.toFixed(1)}/mo)  hitRate=${(hitRate * 100).toFixed(1)}%  ` +
      `flatPnL total=₦${flatTotal.toLocaleString()} (${(flatWin * 100).toFixed(0)}% mo +)  ` +
      `compound meanFinal=₦${Math.round(compMean).toLocaleString()} (${(compWin * 100).toFixed(0)}% mo +)`
    );
  }
}

// ── Detailed last-12-months view at the production threshold ────────
const cutoff = days[days.length - 1].slice(0, 7);
console.log(`\n=== LAST 12 MONTHS detail (thr=0.78, fixed 2.0) ===`);
const { monthly: m78, tickets: t78 } = simulate(0.78, "fixed2");
const recent = [...m78.entries()].sort().slice(-12);
for (const [mo, m] of recent) {
  console.log(`${mo}: ${m.days} tickets, ${m.hits} hits (${m.days ? ((m.hits / m.days) * 100).toFixed(0) : 0}%), flat PnL ₦${m.flatPnL.toLocaleString()}, compound final ₦${Math.round(m.T).toLocaleString()}`);
}
