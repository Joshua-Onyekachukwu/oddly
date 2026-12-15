#!/usr/bin/env node

/**
 * Historical Closing-Odds Backfill — football-data.co.uk CSVs → odds_snapshots
 *
 * football-data.co.uk publishes per-match CLOSING 1X2 (and O/U 2.5) odds for
 * 25+ seasons as free CSVs. odds_snapshots only has live-sync data since
 * ~Nov 27, so market-blend / calibration analysis has no historical price
 * data. This script fills that gap:
 *
 *   CSV row → match fixture (league + normalized team names + date ±1d)
 *           → odds_snapshots rows, one per (bookmaker, market, selection)
 *
 * Conventions written (match src/lib/sync/odds.ts + worker/models/
 * market-feature.js):
 *   market    = "match_result" | "over_under_2.5"
 *   selection = "home" | "draw" | "away" | "over" | "under"
 *   bookmaker = lowercase canonical (bet365, pinnacle, market_max, ...)
 *   snapshot_time = kickoff_time - 60s  → these ARE closing prices, i.e. the
 *     last pre-match quotes; market-feature.js treats the earliest
 *     strictly-pre-kickoff snapshot as the opening board, which for finished
 *     fixtures is exactly the closing price the analysis wants.
 *   source    = "football-data-csv"     (requires the source column added by
 *     supabase/migrations/20270104000000_odds_snapshots_source.sql)
 *
 * Idempotent: any (fixture_id, bookmaker, market, selection) that already
 * has an odds_snapshots row is skipped — live-synced odds always win.
 *
 * Usage:
 *   node scripts/backfill-odds-csv.js                      # all mapped leagues, last 5 seasons
 *   node scripts/backfill-odds-csv.js E0,E1 SP1            # subset of league codes
 *   node scripts/backfill-odds-csv.js "" 2425,2324         # all leagues, specific seasons
 *   node scripts/backfill-odds-csv.js E0 "" --dry-run      # match report only, no writes
 *
 * DB access: direct pg via SUPABASE_POOLER_HOST (same as apply-sql-file.js).
 */

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
const {
  LEAGUE_MAP,
  BOOKMAKER_PREFIXES,
  MAIN_URL,
  fetchCSV,
  parseCSV,
  parseDate,
  normalizeTeamName,
} = require("./lib/football-data-common");

// Seasons the fixtures table actually covers (min kickoff 2021-07-23 ≈
// start of 2021-22). Newest first — calibration windows (FIT_WINDOW_DAYS=365)
// care about the recent seasons, so they are backfilled first.
const DEFAULT_SEASONS = ["2526", "2425", "2324", "2223", "2122"];

const SOURCE = "football-data-csv";
const SNAPSHOT_BEFORE_KICKOFF_MS = 60_000;
const INSERT_CHUNK = 400;
const EXISTING_CHUNK = 1000;
const FETCH_DELAY_MS = 400;

// ─── env / db ────────────────────────────────────────────────────────────────

function loadEnv() {
  const env = {};
  fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8")
    .split("\n")
    .forEach((l) => {
      if (l.startsWith("#") || !l.includes("=")) return;
      const i = l.indexOf("=");
      env[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^"|"$/g, "");
    });
  return env;
}

function connect() {
  const env = loadEnv();
  const url =
    `postgresql://postgres.${env.SUPABASE_PROJECT_REF}` +
    `:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@${env.SUPABASE_POOLER_HOST}:5432/postgres`;
  return new Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
}

// Pooler connections drop on long runs — reconnect once and retry.
let db = null;
async function ensureDb() {
  if (!db) {
    db = connect();
    await db.connect();
  }
  return db;
}
function isConnError(e) {
  return /connection|terminat|ECONN|ETIMEDOUT|EPIPE|ECONNRESET/i.test(e && e.message || "");
}
async function q(text, params) {
  try {
    return await (await ensureDb()).query(text, params);
  } catch (e) {
    if (!isConnError(e)) throw e;
    try { await db.end(); } catch (_) {}
    db = null;
    return (await ensureDb()).query(text, params);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── fixture index ───────────────────────────────────────────────────────────
// Fixtures are indexed by NORMALIZED TEAM NAMES + UTC kickoff date rather
// than team ids: ~150 teams have league_id NULL and a few canonical names
// are duplicated (e.g. two "1. Köln" rows), so id-based resolution is
// fragile. Normalized names are stable and alias-resolved on both sides.
// key: "normHome|normAway|YYYY-MM-DD" -> array of candidates

function utcDate(d) {
  return new Date(d).toISOString().slice(0, 10);
}
function shiftDate(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ─── odds extraction ─────────────────────────────────────────────────────────

function parseOdds(v) {
  if (v == null || v === "") return null;
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 1.0 ? n : null;
}

// Totals columns use a different naming scheme than 1X2: `<prefix>>2.5` /
// `<prefix><2.5` (Pinnacle is "P" here vs "PS" for 1X2). Optional "C"
// variants exist; we take the non-C (plain) columns for consistency with
// the plain H/D/A 1X2 columns already written.
const TOTALS_PREFIXES = {
  B365: "bet365",
  BF: "betfair",
  BFE: "betfair_exch",
  BWH: "boylesports",
  P: "pinnacle",
  PS: "pinnacle",
  WH: "william_hill",
  VC: "vc_bet",
  LB: "ladbrokes",
  SJ: "stanjames",
  "1XB": "1xbet",
  Max: "market_max",
  Avg: "market_avg",
};

/**
 * Extract odds_snapshots-shaped rows from one CSV row for a fixture.
 * Returns array of { bookmaker, market, selection, odds }.
 */
function extractOdds(csvRow) {
  const out = [];
  for (const [prefix, book] of Object.entries(BOOKMAKER_PREFIXES)) {
    const h = parseOdds(csvRow[`${prefix}H`]);
    const d = parseOdds(csvRow[`${prefix}D`]);
    const a = parseOdds(csvRow[`${prefix}A`]);
    if (h != null) out.push({ bookmaker: book, market: "match_result", selection: "home", odds: h });
    if (d != null) out.push({ bookmaker: book, market: "match_result", selection: "draw", odds: d });
    if (a != null) out.push({ bookmaker: book, market: "match_result", selection: "away", odds: a });
  }

  // Over/Under 2.5 — scan keys for `<prefix>>2.5` / `<prefix><2.5`.
  // First prefix wins per (book, selection) so "P"/"PS" duplicates can't
  // double-count pinnacle.
  const seenTotals = new Set();
  for (const key of Object.keys(csvRow)) {
    const m = key.match(/^([A-Za-z0-9]+?)(C?)>(2\.5|1\.5|3\.5|4\.5)$/) ||
              key.match(/^([A-Za-z0-9]+?)(C?)<(2\.5|1\.5|3\.5|4\.5)$/);
    if (!m) continue;
    const [, prefix, , lineStr] = m;
    const book = TOTALS_PREFIXES[prefix];
    if (!book) continue;
    const over = key.includes(">");
    const sel = over ? "over" : "under";
    const dedupeKey = `${book}|over_under_${lineStr}|${sel}`;
    if (seenTotals.has(dedupeKey)) continue;
    const odds = parseOdds(csvRow[key]);
    if (odds == null) continue;
    seenTotals.add(dedupeKey);
    out.push({ bookmaker: book, market: `over_under_${lineStr}`, selection: sel, odds });
  }
  return out;
}

// ─── main ────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const leagueArg = args.find((a) => !a.startsWith("--"));
  const seasonsArg = args.filter((a) => !a.startsWith("--"))[1];
  const targetCodes = leagueArg ? leagueArg.split(",").map((s) => s.trim()).filter(Boolean) : Object.keys(LEAGUE_MAP);
  const seasonOverride = seasonsArg ? seasonsArg.split(",").map((s) => s.trim()).filter(Boolean) : null;

  console.log("⚽ Historical closing-odds backfill (football-data.co.uk → odds_snapshots)");
  console.log(`   leagues: ${targetCodes.join(",") || "ALL"}   seasons: ${seasonOverride ? seasonOverride.join(",") : DEFAULT_SEASONS.join(",")}   dryRun: ${dryRun}`);
  console.log("━".repeat(60));

  await ensureDb();

  // ── Load leagues ──
  const { rows: leagueRows } = await q("select id, name from leagues");
  const leagueIdByName = new Map();
  for (const l of leagueRows) leagueIdByName.set(l.name.toLowerCase(), l.id);
  console.log(`Loaded ${leagueRows.length} leagues`);

  const totals = { fixturesWithOdds: 0, rowsInserted: 0, skippedExisting: 0, csvRows: 0, matched: 0 };
  const perLeagueReport = [];

  for (const code of targetCodes) {
    const league = LEAGUE_MAP[code];
    if (!league) { console.log(`\n⚠️  Unknown league code: ${code}`); continue; }

    const dbName = league.dbName || league.name;
    const leagueId = leagueIdByName.get(dbName.toLowerCase()) || leagueIdByName.get(league.name.toLowerCase());
    if (!leagueId) {
      console.log(`\n⏭️  ${league.name}: no matching league in DB (looked for "${dbName}") — skipping`);
      continue;
    }

    // Fixtures for this league, joined to team names for norm-name indexing
    const { rows: fixRows } = await q(
      `select f.id, f.kickoff_time, f.home_score, f.away_score, f.status,
              th.canonical_name as home_name, ta.canonical_name as away_name
       from fixtures f
       join teams th on th.id = f.home_team_id
       join teams ta on ta.id = f.away_team_id
       where f.league_id = $1`,
      [leagueId]
    );
    if (fixRows.length === 0) {
      console.log(`\n⏭️  ${league.name}: 0 fixtures in DB — skipping`);
      continue;
    }

    // Index: "normHome|normAway|date" -> candidates
    const fixIndex = new Map();
    const fixNames = new Set(); // every normalized team name in this league's fixtures
    for (const f of fixRows) {
      const nh = normalizeTeamName(f.home_name);
      const na = normalizeTeamName(f.away_name);
      if (!nh || !na) continue;
      fixNames.add(nh);
      fixNames.add(na);
      const d = utcDate(f.kickoff_time);
      const key = `${nh}|${na}|${d}`;
      const cand = {
        id: f.id,
        kickoffMs: new Date(f.kickoff_time).getTime(),
        hg: f.home_score,
        ag: f.away_score,
        finished: f.status === "finished",
      };
      if (!fixIndex.has(key)) fixIndex.set(key, []);
      fixIndex.get(key).push(cand);
    }

    const leagueStats = {
      code, name: league.name, dbName, fixtures: fixRows.length,
      csvRows: 0, matched: 0, ambiguous: 0, noTeam: 0, noFixture: 0,
      fixturesWithOdds: new Set(), rowsWritten: 0, skippedExisting: 0,
      unmatchedTeams: new Map(),
    };

    const seasons = seasonOverride || DEFAULT_SEASONS.filter((s) => league.seasons.includes(s));

    for (const season of seasons) {
      const url = MAIN_URL.replace("{season}", season).replace("{code}", code);
      let rows;
      try {
        const csv = await fetchCSV(url);
        rows = parseCSV(csv);
      } catch (e) {
        if (!/HTTP 404/.test(e.message)) console.log(`   ${season}: fetch error ${e.message}`);
        continue;
      }
      if (!rows.length) continue;
      leagueStats.csvRows += rows.length;

      // Phase 1: match CSV rows → fixtures, build candidate odds rows
      const pending = []; // { fixtureId, kickoffMs, extracted: [...] }
      for (const row of rows) {
        const kickoff = parseDate(row.Date);
        if (!kickoff) continue;
        const homeNorm = normalizeTeamName(row.HomeTeam);
        const awayNorm = normalizeTeamName(row.AwayTeam);
        if (!homeNorm || !awayNorm) {
          leagueStats.noTeam++;
          if (!homeNorm) leagueStats.unmatchedTeams.set(row.HomeTeam, (leagueStats.unmatchedTeams.get(row.HomeTeam) || 0) + 1);
          if (!awayNorm) leagueStats.unmatchedTeams.set(row.AwayTeam, (leagueStats.unmatchedTeams.get(row.AwayTeam) || 0) + 1);
          continue;
        }

        // Candidate fixtures on d-1, d, d+1 (UTC) — CSV date is local match
        // date, kickoff_time is stored as UTC so late games can shift a day.
        const hg = row.FTHG != null && row.FTHG !== "" ? parseInt(row.FTHG, 10) : null;
        const ag = row.FTAG != null && row.FTAG !== "" ? parseInt(row.FTAG, 10) : null;
        let candidates = [];
        for (const off of [0, -1, 1]) {
          const arr = fixIndex.get(`${homeNorm}|${awayNorm}|${shiftDate(kickoff, off)}`);
          if (arr) candidates = candidates.concat(arr);
        }
        if (candidates.length === 0) {
          leagueStats.noFixture++;
          // Diagnostic: name absent from this league's fixture set entirely
          // → alias gap; present but no date match → genuine fixture gap.
          if (!fixNames.has(homeNorm)) {
            leagueStats.unmatchedTeams.set(row.HomeTeam, (leagueStats.unmatchedTeams.get(row.HomeTeam) || 0) + 1);
          }
          if (!fixNames.has(awayNorm)) {
            leagueStats.unmatchedTeams.set(row.AwayTeam, (leagueStats.unmatchedTeams.get(row.AwayTeam) || 0) + 1);
          }
          continue;
        }
        let fixture = candidates.find((c) => c.finished) || candidates[0];
        if (candidates.length > 1) {
          const scored = candidates.filter(
            (c) => hg != null && ag != null && c.hg === hg && c.ag === ag
          );
          if (scored.length >= 1) fixture = scored.find((c) => c.finished) || scored[0];
          leagueStats.ambiguous++;
        }

        const extracted = extractOdds(row);
        if (extracted.length === 0) continue;
        pending.push({ fixtureId: fixture.id, kickoffMs: fixture.kickoffMs, extracted });
        leagueStats.matched++;
        leagueStats.fixturesWithOdds.add(fixture.id);
      }

      // Phase 2: skip (fixture,book,market,selection) combos that already
      // have odds_snapshots rows (live-synced data wins).
      const fixtureIds = [...new Set(pending.map((p) => p.fixtureId))];
      const existing = new Set();
      for (let i = 0; i < fixtureIds.length; i += EXISTING_CHUNK) {
        const chunk = fixtureIds.slice(i, i + EXISTING_CHUNK);
        const { rows: ex } = await q(
          `select fixture_id, bookmaker, market, selection
           from odds_snapshots where fixture_id = any($1::uuid[])`,
          [chunk]
        );
        for (const r of ex) existing.add(`${r.fixture_id}|${r.bookmaker}|${r.market}|${r.selection}`);
      }

      // Phase 3: build + insert rows
      const insertRows = [];
      const seen = new Set();
      for (const p of pending) {
        const snapIso = new Date(p.kickoffMs - SNAPSHOT_BEFORE_KICKOFF_MS).toISOString();
        for (const o of p.extracted) {
          const key = `${p.fixtureId}|${o.bookmaker}|${o.market}|${o.selection}`;
          if (existing.has(key) || seen.has(key)) { leagueStats.skippedExisting++; continue; }
          seen.add(key);
          insertRows.push([p.fixtureId, o.bookmaker, o.market, o.selection, o.odds, snapIso]);
        }
      }

      if (!dryRun) {
        for (let i = 0; i < insertRows.length; i += INSERT_CHUNK) {
          const chunk = insertRows.slice(i, i + INSERT_CHUNK);
          const values = [];
          const params = [];
          chunk.forEach((r, j) => {
            const b = j * 6;
            values.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},'${SOURCE}')`);
            params.push(r[0], r[1], r[2], r[3], r[4], r[5]);
          });
          try {
            await q(
              `insert into odds_snapshots (fixture_id, bookmaker, market, selection, odds, snapshot_time, source)
               values ${values.join(",")}`,
              params
            );
            leagueStats.rowsWritten += chunk.length;
          } catch (e) {
            // Fall back to row-by-row so one bad row doesn't lose the chunk
            for (const r of chunk) {
              try {
                await q(
                  `insert into odds_snapshots (fixture_id, bookmaker, market, selection, odds, snapshot_time, source)
                   values ($1,$2,$3,$4,$5,$6,'${SOURCE}')`,
                  r
                );
                leagueStats.rowsWritten++;
              } catch (e2) { /* duplicate/race — skip */ }
            }
          }
        }
      } else {
        leagueStats.rowsWritten += insertRows.length;
      }

      console.log(
        `   ${season}: ${rows.length} csv rows → ${pending.length} matched fixtures, ` +
        `${insertRows.length} odds rows${dryRun ? " (dry-run)" : ` written, ${leagueStats.skippedExisting} skipped-existing`}`
      );
      await sleep(FETCH_DELAY_MS);
    }

    totals.csvRows += leagueStats.csvRows;
    totals.matched += leagueStats.matched;
    totals.fixturesWithOdds += leagueStats.fixturesWithOdds.size;
    totals.rowsInserted += leagueStats.rowsWritten;
    totals.skippedExisting += leagueStats.skippedExisting;
    perLeagueReport.push(leagueStats);

    const topMiss = [...leagueStats.unmatchedTeams.entries()]
      .sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([n, c]) => `${n}(${c})`).join(", ");
    console.log(
      `\n📊 ${league.name} [${code}]: ${leagueStats.fixtures} fixtures | ` +
      `${leagueStats.csvRows} csv rows | matched ${leagueStats.matched} | ` +
      `fixtures w/ odds ${leagueStats.fixturesWithOdds.size} | ` +
      `rows ${leagueStats.rowsWritten} | skipped-existing ${leagueStats.skippedExisting} | ` +
      `noTeam ${leagueStats.noTeam} noFixture ${leagueStats.noFixture} ambiguous ${leagueStats.ambiguous}` +
      (topMiss ? `\n   unmatched teams: ${topMiss}` : "")
    );
  }

  try { if (db) await db.end(); } catch (_) {}

  console.log("\n" + "━".repeat(60));
  console.log("📊 TOTALS");
  console.log(`   csv rows scanned:      ${totals.csvRows}`);
  console.log(`   csv rows matched:      ${totals.matched}`);
  console.log(`   fixtures w/ odds:      ${totals.fixturesWithOdds}`);
  console.log(`   odds rows ${dryRun ? "would-write" : "written"}: ${totals.rowsInserted}`);
  console.log(`   skipped (existing):    ${totals.skippedExisting}`);
  if (dryRun) console.log("\n(dry-run — nothing was written)");
}

main().catch((e) => { console.error("❌", e); process.exit(1); });
