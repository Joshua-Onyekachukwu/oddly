/**
 * Materialize team_motivation — standings position + motivation class per
 * team per season.
 *
 * For each league:
 *  1. Cluster ALL fixtures (any status) into season windows (>60d gaps).
 *  2. Standings are computed from the most recent cluster containing
 *     finished fixtures ("reference table") via computeStandings.
 *  3. Season progress is evaluated against the season window containing
 *     `now` (start = min(clusterStart, most recent Aug 1)).
 *
 * CAVEAT: when the current season has no finished fixtures yet (e.g. early
 * 2026-27), position/points/gaps reflect the LAST completed season table
 * while season_label/motivation reflect the current season window. This is
 * the "latest known table" carry-over documented in motivation.ts.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/materialize-motivation.ts
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import {
  aug1OnOrBefore,
  computeLeagueMotivation,
  deriveSeasonWindows,
  fixturesToStandingInput,
  seasonLabelForStart,
  seasonProgress,
  FixtureLite,
} from "../src/lib/football/motivation";
import { computeStandings } from "../src/lib/football/standings";

// ─── Config ────────────────────────────────────────────────────────────────

const EUROPEAN_SPOTS = parseInt(process.env.MOTIVATION_EUROPEAN_SPOTS || "5", 10);
const MIN_TEAMS = 4;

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

async function fetchAll(table: string, select: string, pageSize = 1000): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase.from(table).select(select).range(from, from + pageSize - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < pageSize) break;
  }
  return out;
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log("=== Materialize team_motivation ===");
  const nowISO = new Date().toISOString();
  const augNow = aug1OnOrBefore(nowISO);
  console.log(`now=${nowISO}  augBoundary=${augNow}  europeanSpots=${EUROPEAN_SPOTS}`);

  const leagues = await fetchAll("leagues", "id, name");
  const leagueName = new Map(leagues.map((l) => [l.id, l.name]));
  console.log(`${leagues.length} leagues`);

  const fixtures = (await fetchAll(
    "fixtures",
    "id, league_id, kickoff_time, status, home_team_id, away_team_id, home_score, away_score"
  )) as FixtureLite[];
  console.log(`${fixtures.length} fixtures loaded`);

  // Group fixtures by league.
  const byLeague = new Map<string, FixtureLite[]>();
  for (const f of fixtures) {
    if (!f.league_id) continue;
    const arr = byLeague.get(f.league_id) || [];
    arr.push(f);
    byLeague.set(f.league_id, arr);
  }

  const rows: any[] = [];
  const skipped: string[] = [];

  for (const [leagueId, fx] of byLeague) {
    const name = leagueName.get(leagueId) || leagueId;
    const kickoffs = fx.map((f) => f.kickoff_time);
    const windows = deriveSeasonWindows(kickoffs);
    if (windows.length === 0) {
      skipped.push(`${name}: no fixtures`);
      continue;
    }

    // Latest cluster (chronological) that contains finished fixtures.
    let standingsWindow = null as null | (typeof windows)[number];
    for (const w of windows) {
      const inWindow = fx.filter((f) => {
        const t = Date.parse(f.kickoff_time ?? "");
        return Number.isFinite(t) && t >= Date.parse(w.start) && t <= Date.parse(w.end);
      });
      const finished = inWindow.filter((f) => (f.status ?? "").toLowerCase() === "finished");
      if (finished.length > 0) standingsWindow = w;
    }
    if (!standingsWindow) {
      skipped.push(`${name}: no finished fixtures`);
      continue;
    }

    // Current season window: last cluster starting on/before now, else first.
    let currentWindow = windows[0];
    for (const w of windows) {
      if (Date.parse(w.start) <= Date.parse(nowISO)) currentWindow = w;
      else break;
    }

    const wStart = Date.parse(standingsWindow.start);
    const wEnd = Date.parse(standingsWindow.end);
    const seasonFixtures = fx
      .filter((f) => {
        const t = Date.parse(f.kickoff_time ?? "");
        return Number.isFinite(t) && t >= wStart && t <= wEnd;
      })
      .sort((a, b) => Date.parse(a.kickoff_time ?? "") - Date.parse(b.kickoff_time ?? ""));

    const standings = computeStandings(fixturesToStandingInput(seasonFixtures));
    if (standings.rows.length < MIN_TEAMS) {
      skipped.push(`${name}: only ${standings.rows.length} teams in table`);
      continue;
    }

    // Progress: earliest of the current cluster start and the Aug boundary
    // before now — handles leagues whose DB coverage starts mid-season.
    const seasonStart = new Date(
      Math.min(Date.parse(currentWindow.start), Date.parse(augNow))
    ).toISOString();
    const progress = seasonProgress(nowISO, seasonStart);
    const seasonLabel = seasonLabelForStart(seasonStart);

    const assessments = computeLeagueMotivation(standings.rows, {
      seasonProgress: progress,
      europeanSpots: EUROPEAN_SPOTS,
    });

    let leagueRows = 0;
    let noTeamId = 0;
    for (const a of assessments) {
      if (!a.teamId) {
        noTeamId += 1;
        continue;
      }
      rows.push({
        league_id: leagueId,
        team_id: a.teamId,
        season_label: seasonLabel,
        position: a.position,
        points: a.points,
        games_played: a.gamesPlayed,
        gap_to_leader: a.gapToLeader,
        gap_to_relegation: a.gapToRelegation,
        motivation_class: a.motivationClass,
        motivation_score: a.motivationScore,
        computed_at: nowISO,
      });
      leagueRows += 1;
    }

    const dist: Record<string, number> = {};
    for (const a of assessments) dist[a.motivationClass] = (dist[a.motivationClass] || 0) + 1;
    console.log(
      `  ${name.padEnd(24)} season=${seasonLabel} table=${standingsWindow.start.slice(0, 10)}→${standingsWindow.end.slice(0, 10)} ` +
        `teams=${standings.rows.length} progress=${progress.toFixed(2)} rows=${leagueRows}` +
        (noTeamId ? ` (skipped ${noTeamId} no-teamId)` : "") +
        ` ${JSON.stringify(dist)}`
    );
  }

  console.log(`\nUpserting ${rows.length} rows ...`);
  const BATCH = 500;
  let upserted = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const { error } = await supabase
      .from("team_motivation")
      .upsert(rows.slice(i, i + BATCH), { onConflict: "league_id,team_id,season_label" });
    if (error) throw new Error(`upsert failed: ${error.message}`);
    upserted += Math.min(BATCH, rows.length - i);
  }

  console.log(`Done. upserted=${upserted}`);
  if (skipped.length) {
    console.log("Skipped leagues:");
    for (const s of skipped) console.log(`  - ${s}`);
  }
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
