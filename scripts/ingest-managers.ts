/**
 * Team Manager Ingester (API-Football /coachs)
 *
 * Populates team_managers (migration 20261230000000_team_managers.sql).
 *
 * API notes (verified against the live API):
 *   - /coachs does NOT accept league/season params — only ?team={apifTeamId}
 *     (or ?id={coachId}). One call per team returns the coach's full career:
 *       response[] = { id, name, ..., career: [ { team:{id,name},
 *         start:{year,month,day}, end:{year,month,day}|null } ] }
 *   - We keep career spells where career.team.id === the APIF team id.
 *   - APIF team ids come from the data/apif-teams.json cache written by
 *     scripts/ingest-venues.ts; if absent, squad lists are re-fetched via
 *     /teams?league&season (free plan: seasons 2022–2024 only).
 *
 * Season rows: for each season year Y in SEASONS_YEARS we compute the
 * approximate season window (Jul–Jun for European leagues, calendar year for
 * Brasileirão/MLS — see seasonWindowForLeague) and pick the spell in charge
 * at the END of that window (latest start among overlapping spells). This
 * captures mid-season changes better than a single "season coach" would.
 *
 * is_new_manager: manager_name differs from the previous season's row
 * (detectNewManager). is_current: latest season row per team.
 * manager_tenure_games: fixtures played since max(season start, spell start)
 * — the spell start date IS known from career data, so tenure is anchored to
 * the real appointment date when available (falls back to season start).
 * first_match_date: earliest DB fixture date for the team inside the window.
 *
 * Free plan is ~100 req/day and ~10 req/min: progress is checkpointed to
 * data/managers-progress.json so the script can be re-run across days.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/ingest-managers.ts
 *   (options: --delay 6500 --limit 50 --dry-run)
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import { normalizeTeamName } from "../src/lib/football/team-normalizer";
import {
  seasonWindowForLeague,
  detectNewManager,
  gamesSinceDate,
} from "../src/lib/football/managers";

// ─── Config ────────────────────────────────────────────────────────────────

const API_BASE = "https://v3.football.api-sports.io";
const RATE_LIMIT_WAIT_MS = 65_000;
const TEAM_CACHE = path.join(__dirname, "..", "data", "apif-teams.json");
const PROGRESS_FILE = path.join(__dirname, "..", "data", "managers-progress.json");
const SEASONS_YEARS = [2022, 2023, 2024, 2025, 2026];

const LEAGUE_API_IDS: Record<string, number> = {
  "Premier League": 39,
  Championship: 40,
  "League One": 41,
  "League Two": 42,
  "La Liga": 140,
  LaLiga2: 141,
  "Serie A": 135,
  "Serie B": 136,
  Bundesliga: 78,
  "2. Bundesliga": 79,
  "Ligue 1": 61,
  "Ligue 2": 62,
  Eredivisie: 88,
  "Primeira Liga": 94,
  "Belgian Pro League": 144,
  "Brasileirão": 71,
  MLS: 253,
  "Scottish Premiership": 179,
  "Super Lig": 203,
  "Champions League": 2,
};
const SQUAD_SEASONS = [2024, 2023, 2022]; // free-plan /teams?league&season window

const args = process.argv.slice(2);
function argVal(flag: string, fallback: string): string {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const DELAY_MS = parseInt(argVal("--delay", "6500"), 10);
const LIMIT = parseInt(argVal("--limit", "0"), 10); // 0 = no limit
const ONLY_LEAGUE = argVal("--league", "");
const DRY_RUN = args.includes("--dry-run");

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
const API_KEY = env.API_FOOTBALL_KEY;
if (!API_KEY) {
  console.error("API_FOOTBALL_KEY missing from .env.local");
  process.exit(1);
}
const supabase = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchJSON(url: string, retries = 4): Promise<any> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { "x-apisports-key": API_KEY } });
      if (res.status === 429) {
        console.warn(`  HTTP 429, backing off ${RATE_LIMIT_WAIT_MS / 1000}s`);
        await sleep(RATE_LIMIT_WAIT_MS);
        continue;
      }
      if (!res.ok) {
        if (attempt === retries) return null;
        await sleep(3000 * (attempt + 1));
        continue;
      }
      const data = await res.json();
      if (data?.errors && typeof data.errors === "object" && Object.keys(data.errors).length > 0) {
        const msg = JSON.stringify(data.errors);
        if (/rate ?limit|too many|daily request limit/i.test(msg)) {
          console.warn(`  API rateLimit error, backing off ${RATE_LIMIT_WAIT_MS / 1000}s`);
          await sleep(RATE_LIMIT_WAIT_MS);
          continue;
        }
        return data;
      }
      return data;
    } catch (e) {
      if (attempt === retries) return null;
      await sleep(3000 * (attempt + 1));
    }
  }
  return null;
}

async function apiFootball(path: string): Promise<any> {
  await sleep(DELAY_MS);
  return fetchJSON(`${API_BASE}${path}`);
}

// ─── Types ─────────────────────────────────────────────────────────────────

interface ApifTeamEntry {
  apifTeamId: number;
  name: string;
  leagueName: string;
  leagueApiId: number;
  season: number;
}

interface CareerDate {
  year?: number;
  month?: number;
  day?: number;
}

interface CareerSpell {
  coachName: string;
  start: string; // YYYY-MM-DD
  end: string | null; // YYYY-MM-DD or null = current
}

function dateStr(d?: CareerDate | null): string | null {
  if (!d || d.year == null) return null;
  return `${d.year}-${String(d.month ?? 1).padStart(2, "0")}-${String(d.day ?? 1).padStart(2, "0")}`;
}

// ─── Progress checkpoint ───────────────────────────────────────────────────

interface Progress {
  doneApifIds: number[];
}

function loadProgress(): Progress {
  if (fs.existsSync(PROGRESS_FILE)) {
    try {
      const p = JSON.parse(fs.readFileSync(PROGRESS_FILE, "utf8"));
      return { doneApifIds: p.doneApifIds || [] };
    } catch { /* fall through */ }
  }
  return { doneApifIds: [] };
}

function saveProgress(p: Progress) {
  fs.mkdirSync(path.dirname(PROGRESS_FILE), { recursive: true });
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(p));
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`Manager ingest — delay ${DELAY_MS}ms${LIMIT ? ` limit=${LIMIT}` : ""}${DRY_RUN ? " [DRY RUN]" : ""}`);

  // 1) APIF team list: prefer the venues cache, else re-fetch squad lists.
  let apifTeams: ApifTeamEntry[] = [];
  if (fs.existsSync(TEAM_CACHE)) {
    try {
      const j = JSON.parse(fs.readFileSync(TEAM_CACHE, "utf8"));
      apifTeams = (j?.teams || []) as ApifTeamEntry[];
    } catch { /* refetch below */ }
  }
  if (apifTeams.length === 0) {
    console.log("No apif-teams.json cache — fetching squad lists (slow)…");
    const seen = new Set<number>();
    for (const [leagueName, apiId] of Object.entries(LEAGUE_API_IDS)) {
      if (ONLY_LEAGUE && leagueName !== ONLY_LEAGUE) continue;
      let got = false;
      for (const season of SQUAD_SEASONS) {
        const data = await apiFootball(`/teams?league=${apiId}&season=${season}`);
        if (Array.isArray(data?.response) && data.response.length > 0) {
          for (const row of data.response) {
            const t = row?.team;
            if (t?.id == null || seen.has(t.id)) continue;
            seen.add(t.id);
            apifTeams.push({
              apifTeamId: t.id,
              name: t.name,
              leagueName,
              leagueApiId: apiId,
              season,
            });
          }
          got = true;
          break;
        }
      }
      if (!got) console.log(`  ! ${leagueName}: no squad list`);
    }
    fs.mkdirSync(path.dirname(TEAM_CACHE), { recursive: true });
    fs.writeFileSync(TEAM_CACHE, JSON.stringify({ teams: apifTeams }, null, 2));
  }
  if (ONLY_LEAGUE) apifTeams = apifTeams.filter((t) => t.leagueName === ONLY_LEAGUE);
  console.log(`APIF teams to process: ${apifTeams.length}`);

  // 2) DB team map: normalized canonical_name → team ids (may be >1).
  const { data: dbTeams, error: tErr } = await supabase
    .from("teams")
    .select("id,canonical_name,country")
    .limit(5000);
  if (tErr) throw tErr;
  const dbByNorm = new Map<string, { id: string; name: string }[]>();
  for (const t of (dbTeams || []) as any[]) {
    const n = normalizeTeamName(t.canonical_name || "");
    if (!n) continue;
    if (!dbByNorm.has(n)) dbByNorm.set(n, []);
    dbByNorm.get(n)!.push({ id: t.id, name: t.canonical_name });
  }

  // 3) Fixture kickoff times per DB team (for tenure games + first match).
  const kickoffsByTeam = new Map<string, string[]>();
  {
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("fixtures")
        .select("kickoff_time, home_team_id, away_team_id")
        .range(from, from + PAGE - 1);
      if (error || !data || data.length === 0) break;
      for (const f of data as any[]) {
        for (const tid of [f.home_team_id, f.away_team_id]) {
          if (!tid) continue;
          if (!kickoffsByTeam.has(tid)) kickoffsByTeam.set(tid, []);
          kickoffsByTeam.get(tid)!.push(f.kickoff_time);
        }
      }
      if (data.length < PAGE) break;
    }
  }
  console.log(`Fixture kickoffs indexed for ${kickoffsByTeam.size} teams`);

  // 4) Process teams (resumable).
  const progress = loadProgress();
  const done = new Set(progress.doneApifIds);
  console.log(`Resuming: ${done.size} APIF teams already processed.`);

  let rowsWritten = 0;
  let teamsMatched = 0;
  let teamsNoCoach = 0;
  let teamsNoDbMatch = 0;
  let apiErrors = 0;
  let processed = 0;

  for (const t of apifTeams) {
    if (done.has(t.apifTeamId)) continue;
    if (LIMIT > 0 && processed >= LIMIT) break;
    processed++;

    const data = await apiFootball(`/coachs?team=${t.apifTeamId}`);
    const entries = Array.isArray(data?.response) ? data.response : [];
    if (data?.errors && Object.keys(data.errors).length > 0) {
      apiErrors++;
      console.log(`  ! coachs?team=${t.apifTeamId} (${t.name}): ${JSON.stringify(data.errors)}`);
      // Don't mark done on hard API errors — retry next run. But daily-limit
      // errors won't recover within the run; keep going anyway (backoff above).
      if (/daily request limit/i.test(JSON.stringify(data.errors))) {
        console.log("  Daily API limit hit — stopping. Re-run after reset.");
        break;
      }
      continue;
    }

    // Spells for THIS team across all coach entries.
    const spells: CareerSpell[] = [];
    for (const entry of entries) {
      const coachName = entry?.name || "";
      for (const c of entry?.career || []) {
        if (c?.team?.id !== t.apifTeamId) continue;
        const start = dateStr(c.start);
        if (!start) continue;
        spells.push({ coachName, start, end: dateStr(c.end) });
      }
    }
    spells.sort((a, b) => a.start.localeCompare(b.start));

    // DB team match.
    const norm = normalizeTeamName(t.name);
    const dbMatches = dbByNorm.get(norm) || [];
    if (dbMatches.length === 0) {
      teamsNoDbMatch++;
      done.add(t.apifTeamId);
      continue;
    }
    if (spells.length === 0) {
      teamsNoCoach++;
      done.add(t.apifTeamId);
      continue;
    }

    // Build per-season rows.
    const seasonRows: {
      season: number;
      manager_name: string;
      spellStart: string;
    }[] = [];
    for (const year of SEASONS_YEARS) {
      const w = seasonWindowForLeague(year, t.leagueName);
      // spells overlapping [w.start, w.endExclusive)
      const overlapping = spells.filter(
        (s) => s.start < w.endExclusive && (s.end == null || s.end >= w.start)
      );
      if (overlapping.length === 0) continue;
      // manager in charge at season end = latest start among overlapping
      const pick = overlapping.reduce((a, b) => (b.start > a.start ? b : a));
      if (!seasonRows.some((r) => r.season === year)) {
        seasonRows.push({ season: year, manager_name: pick.coachName, spellStart: pick.start });
      }
    }
    seasonRows.sort((a, b) => a.season - b.season);
    if (seasonRows.length === 0) {
      teamsNoCoach++;
      done.add(t.apifTeamId);
      continue;
    }

    const latestSeason = seasonRows[seasonRows.length - 1].season;
    const nameBySeason = new Map(seasonRows.map((r) => [r.season, r.manager_name]));

    const computedAt = new Date().toISOString();
    for (const dbTeam of dbMatches) {
      const kickoffs = kickoffsByTeam.get(dbTeam.id) || [];
      // delete existing rows for this team → clean is_current recompute
      if (!DRY_RUN) {
        await supabase.from("team_managers").delete().eq("team_id", dbTeam.id);
      }
      const upsertRows = seasonRows.map((r) => {
        const w = seasonWindowForLeague(r.season, t.leagueName);
        const prevSeason = r.season - 1;
        const prevName = nameBySeason.get(prevSeason) ?? null;
        const since = r.spellStart > w.start ? r.spellStart : w.start;
        const tenure = gamesSinceDate(kickoffs, since);
        // earliest fixture date inside the season window
        const inWindow = kickoffs
          .map((k) => (k || "").slice(0, 10))
          .filter((d) => d >= w.start && d < w.endExclusive)
          .sort();
        return {
          team_id: dbTeam.id,
          apif_team_id: t.apifTeamId,
          manager_name: r.manager_name,
          season: r.season,
          is_current: r.season === latestSeason,
          is_new_manager: detectNewManager(r.manager_name, prevName),
          manager_tenure_games: tenure,
          first_match_date: inWindow[0] || null,
          computed_at: computedAt,
        };
      });
      rowsWritten += upsertRows.length;
      if (!DRY_RUN) {
        const { error } = await supabase
          .from("team_managers")
          .upsert(upsertRows, { onConflict: "team_id,season" });
        if (error) console.warn(`    ! upsert failed for ${dbTeam.name}: ${error.message}`);
      }
      teamsMatched++;
    }

    done.add(t.apifTeamId);
    if (processed % 20 === 0) {
      progress.doneApifIds = [...done];
      saveProgress(progress);
      console.log(`  … ${processed} processed, ${done.size} total done, ${rowsWritten} rows`);
    }
  }

  progress.doneApifIds = [...done];
  if (!DRY_RUN) saveProgress(progress);

  const { count } = await supabase
    .from("team_managers")
    .select("team_id", { count: "exact", head: true });

  console.log("\n===== DONE =====");
  console.log(`APIF teams processed this run: ${processed}`);
  console.log(`DB teams matched: ${teamsMatched}  no-coach-data: ${teamsNoCoach}  no-db-match: ${teamsNoDbMatch}  api errors: ${apiErrors}`);
  console.log(`team_managers rows: ${count ?? "?"}`);
  if (LIMIT > 0 && apifTeams.length > done.size) {
    console.log(`More teams remain — re-run to continue (progress checkpointed).`);
  }
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
