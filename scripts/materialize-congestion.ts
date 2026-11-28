/**
 * Materialize fixture_congestion — per-fixture congestion/rotation signals
 * for upcoming fixtures (default horizon: next 30 days).
 *
 * For every upcoming fixture, gathers ALL fixtures for both teams
 * (any status, full history) plus player_appearances minutes per day, then
 * computes the flat fixture_congestion row via computeFixtureCongestion.
 *
 * Data notes:
 *  - player_appearances.minutes_played match_date coverage currently ends
 *    ~mid-2024, so *_minutes_14d is usually 0 for current fixtures. The
 *    column degrades gracefully (documented in the migration).
 *  - Only "Champions League" exists as a European competition league in
 *    the DB today; the European lookback is name-regex based and will pick
 *    up UEL/UECL automatically if those leagues are added.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/materialize-congestion.ts
 *   (optionally: --days 30)
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import {
  computeFixtureCongestion,
  isEuropeanLeagueName,
  CongestionMatch,
} from "../src/lib/football/congestion";

// ─── Config ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const daysIdx = args.indexOf("--days");
const HORIZON_DAYS = daysIdx >= 0 ? parseInt(args[daysIdx + 1] || "30", 10) : 30;
const APPEARANCE_LOOKBACK_DAYS = 45; // > 14d window to be safe across timezones

// ─── Env / Supabase ────────────────────────────────────────────────────────

function loadEnv(): Record<string, string> {
  const envPath = path.join(__dirname, "..", ".env.local");
  const env: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return env;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[t.slice(0, i).trim()] = v;
  }
  return env;
}

const env = loadEnv();
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

async function fetchAll(
  table: string,
  select: string,
  opts: { eq?: [string, string]; inFilter?: [string, string[]]; gte?: [string, string]; lte?: [string, string] } = {},
  pageSize = 1000
): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += pageSize) {
    let q = supabase.from(table).select(select).range(from, from + pageSize - 1);
    if (opts.eq) q = q.eq(opts.eq[0], opts.eq[1]);
    if (opts.inFilter) q = q.in(opts.inFilter[0], opts.inFilter[1]);
    if (opts.gte) q = q.gte(opts.gte[0], opts.gte[1]);
    if (opts.lte) q = q.lte(opts.lte[0], opts.lte[1]);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < pageSize) break;
  }
  return out;
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`=== Materialize fixture_congestion (horizon=${HORIZON_DAYS}d) ===`);
  const now = new Date();
  const horizonEnd = new Date(now.getTime() + HORIZON_DAYS * 86_400_000).toISOString();
  const nowISO = now.toISOString();
  const earliestNeeded = new Date(
    now.getTime() - (14 + APPEARANCE_LOOKBACK_DAYS) * 86_400_000
  )
    .toISOString()
    .slice(0, 10);

  const leagues = await fetchAll("leagues", "id, name");
  const leagueName = new Map(leagues.map((l) => [l.id, l.name]));

  // Upcoming fixtures in horizon.
  const upcoming = await fetchAll("fixtures", "id, league_id, kickoff_time, status, home_team_id, away_team_id", {
    gte: ["kickoff_time", nowISO],
    lte: ["kickoff_time", horizonEnd],
  });
  const fixtures = upcoming.filter((f) => f.home_team_id && f.away_team_id);
  console.log(`${fixtures.length} upcoming fixtures in ${HORIZON_DAYS}d window`);
  if (fixtures.length === 0) {
    console.log("Nothing to do.");
    return;
  }

  const teamIds = [...new Set(fixtures.flatMap((f) => [f.home_team_id, f.away_team_id]))];
  console.log(`${teamIds.length} distinct teams`);

  // All fixtures for those teams (any date/status) for congestion windows.
  // Chunk the .in() filter to stay under URL limits.
  const allTeamFixtures: any[] = [];
  const CHUNK = 40;
  for (let i = 0; i < teamIds.length; i += CHUNK) {
    const chunk = teamIds.slice(i, i + CHUNK);
    const rows = await fetchAll("fixtures", "id, league_id, kickoff_time, status, home_team_id, away_team_id", {
      inFilter: ["home_team_id", chunk],
    });
    // fetchAll with in on home only; need away side too — do separately below.
    allTeamFixtures.push(...rows);
    const rowsAway = await fetchAll("fixtures", "id, league_id, kickoff_time, status, home_team_id, away_team_id", {
      inFilter: ["away_team_id", chunk],
    });
    allTeamFixtures.push(...rowsAway);
  }
  // Dedupe by fixture id.
  const seenFx = new Set<string>();
  const teamFixtureList = allTeamFixtures.filter((f) => {
    if (!f.id || seenFx.has(f.id)) return false;
    seenFx.add(f.id);
    return true;
  });
  console.log(`${teamFixtureList.length} team-fixture rows loaded`);

  // Minutes per team per day from player_appearances (recent window only).
  const dailyMinutes = new Map<string, Record<string, number>>(); // teamId -> date -> minutes
  const MIN_CHUNK = 60;
  for (let i = 0; i < teamIds.length; i += MIN_CHUNK) {
    const chunk = teamIds.slice(i, i + MIN_CHUNK);
    const apps = await fetchAll(
      "player_appearances",
      "team_id, match_date, minutes_played",
      {
        inFilter: ["team_id", chunk],
        gte: ["match_date", earliestNeeded],
      }
    );
    for (const a of apps) {
      if (!a.team_id || !a.match_date) continue;
      const day = String(a.match_date).slice(0, 10);
      const m = dailyMinutes.get(a.team_id) || {};
      m[day] = (m[day] || 0) + (Number(a.minutes_played) || 0);
      dailyMinutes.set(a.team_id, m);
    }
    console.log(`  appearances chunk ${i / MIN_CHUNK + 1}: ${apps.length} rows`);
  }
  const teamsWithMinutes = [...dailyMinutes.values()].filter((d) => Object.keys(d).length > 0).length;
  console.log(`minutes data: ${teamsWithMinutes}/${teamIds.length} teams have recent appearance minutes`);

  // Index team fixtures by team.
  const matchesByTeam = new Map<string, CongestionMatch[]>();
  for (const f of teamFixtureList) {
    const entry: CongestionMatch = {
      kickoffTime: f.kickoff_time,
      leagueName: leagueName.get(f.league_id) || null,
      isEuropeanCompetition: isEuropeanLeagueName(leagueName.get(f.league_id)),
    };
    if (f.home_team_id) {
      const arr = matchesByTeam.get(f.home_team_id) || [];
      arr.push(entry);
      matchesByTeam.set(f.home_team_id, arr);
    }
    if (f.away_team_id) {
      const arr = matchesByTeam.get(f.away_team_id) || [];
      arr.push(entry);
      matchesByTeam.set(f.away_team_id, arr);
    }
  }

  // Build + upsert rows.
  const rows: any[] = [];
  const computedAt = new Date().toISOString();
  for (const f of fixtures) {
    const leagueNm = leagueName.get(f.league_id) || null;
    // The assessed fixture IS in matchesByTeam — remove exactly one
    // occurrence (matched by kickoff + league) per side.
    const sideMatches = (tid: string) => {
      const list = (matchesByTeam.get(tid) || []).slice();
      const idx = list.findIndex(
        (m) => m.kickoffTime === f.kickoff_time && m.leagueName === leagueNm
      );
      if (idx >= 0) list.splice(idx, 1);
      return list;
    };
    const row = computeFixtureCongestion({
      fixtureId: f.id,
      kickoffTime: f.kickoff_time,
      leagueName: leagueNm,
      homeTeamId: f.home_team_id,
      awayTeamId: f.away_team_id,
      home: {
        teamId: f.home_team_id,
        matches: sideMatches(f.home_team_id),
        dailyMinutes: dailyMinutes.get(f.home_team_id) || null,
      },
      away: {
        teamId: f.away_team_id,
        matches: sideMatches(f.away_team_id),
        dailyMinutes: dailyMinutes.get(f.away_team_id) || null,
      },
    });
    rows.push({ ...row, computed_at: computedAt });
  }

  console.log(`Upserting ${rows.length} fixture_congestion rows ...`);
  const BATCH = 200;
  for (let i = 0; i < rows.length; i += BATCH) {
    const { error } = await supabase
      .from("fixture_congestion")
      .upsert(rows.slice(i, i + BATCH), { onConflict: "fixture_id" });
    if (error) throw new Error(`upsert failed: ${error.message}`);
  }
  console.log(`Done. rows=${rows.length}`);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
