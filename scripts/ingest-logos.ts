/**
 * Team + League Logo Ingester (API-Football + TheSportsDB fallback)
 *
 * Populates `teams.logo`, `leagues.logo` and `leagues.country_flag`.
 *
 * - Leagues: GET /leagues?id={apiId} -> response[0].league.logo + country.flag
 * - Teams:   GET /teams?league={apiId}&season={year} -> response[].team.logo
 *   Free-plan note: /teams?league= only works for seasons 2022-2024, so we
 *   try 2024 -> 2023 -> 2022 per league (logos are stable across seasons).
 *   Squad lists are merged into ONE global normalized-name -> logo map
 *   because teams move between leagues and many DB rows have league_id NULL.
 * - Matching: both sides normalized via src/lib/football/team-normalizer.ts.
 * - Unmatched teams fall back to TheSportsDB searchteams (free key "3").
 *
 * Free tier is ~10 req/min per endpoint: default delay is 6.5s and 429 /
 * "rateLimit" error payloads trigger a 65s backoff + retry.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/ingest-logos.ts
 *   (options: --delay 6500 --no-thesportsdb --league "Premier League" --dry-run)
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import { normalizeTeamName } from "../src/lib/football/team-normalizer";

// ─── Config ────────────────────────────────────────────────────────────────

const API_BASE = "https://v3.football.api-sports.io";
const TSD_BASE = `https://www.thesportsdb.com/api/v1/json/${process.env.TSD_KEY || "123"}`; // free test key (key "3" is permanently disabled)
const SEASONS = [2024, 2023, 2022];
const RATE_LIMIT_WAIT_MS = 65_000;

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
  NPFL: 168, // probably absent from API-Football; failure is logged, not fatal
};

const args = process.argv.slice(2);
function argVal(flag: string, fallback: string): string {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const DELAY_MS = parseInt(argVal("--delay", "6500"), 10);
const TSD_DELAY_MS = parseInt(argVal("--tsd-delay", "400"), 10);
const ONLY_LEAGUE = argVal("--league", "");
const USE_TSD = !args.includes("--no-thesportsdb");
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

// ─── HTTP ──────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Set once API-Football reports the daily quota is exhausted — skips all
// further API calls so re-runs go straight to the matching/TSD phase.
let apiDailyLimited = false;

async function fetchJSON(url: string, headers: Record<string, string> = {}, retries = 4): Promise<any> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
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
      // API-Football reports rate limits inside the errors payload
      if (data?.errors && typeof data.errors === "object" && Object.keys(data.errors).length > 0) {
        const msg = JSON.stringify(data.errors);
        if (/request limit for the day/i.test(msg)) {
          apiDailyLimited = true;
          console.warn("  API-Football daily request limit reached — skipping remaining API calls");
          return data;
        }
        if (/rate ?limit|too many/i.test(msg)) {
          console.warn(`  API rateLimit error, backing off ${RATE_LIMIT_WAIT_MS / 1000}s`);
          await sleep(RATE_LIMIT_WAIT_MS);
          continue;
        }
        return data; // other API errors: return as-is, caller inspects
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
  if (apiDailyLimited) return null;
  await sleep(DELAY_MS);
  return fetchJSON(`${API_BASE}${path}`, { "x-apisports-key": API_KEY });
}

// ─── TheSportsDB fallback ──────────────────────────────────────────────────

function tsdNameVariants(name: string): string[] {
  const variants = [name];
  let cur = name;
  const stripPatterns = [
    /\b(fc|cf|afc|sc|ac|as|ss|rc|ud|cd|sk|fk|bk|if|ik|vfl|vfb|tsg|sv|bv|bsc)\b/gi,
    /\b(club|de|del|la|el|the)\b/gi,
    /\b(futbol|football|calcio|futebol|spor|spor kulubu|futbol kulubu)\b/gi,
    /\s+/g,
  ];
  for (const p of stripPatterns) {
    const next = cur.replace(p, " ").replace(/\s+/g, " ").trim();
    if (next && next !== cur && next.length > 2) {
      variants.push(next);
      cur = next;
    }
  }
  return [...new Set(variants)];
}

async function thesportsdbLogo(teamName: string): Promise<string | null> {
  for (const variant of tsdNameVariants(teamName)) {
    const url = `${TSD_BASE}/searchteams.php?t=${encodeURIComponent(variant)}&strSport=soccer`;
    const data = await fetchJSON(url, {}, 1); // TSD returns plain text on quota/errors — don't retry long
    const teams = data?.teams;
    if (Array.isArray(teams) && teams.length > 0) {
      const norm = normalizeTeamName(teamName);
      const exact = teams.find((t: any) => normalizeTeamName(t.strTeam || "") === norm);
      const badge = (exact || teams[0])?.strBadge;
      if (badge && badge !== "") return badge;
    }
    await sleep(TSD_DELAY_MS);
  }
  return null;
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`Logo ingest — delay ${DELAY_MS}ms, TheSportsDB ${USE_TSD ? "on" : "off"}${DRY_RUN ? " [DRY RUN]" : ""}`);

  // 1) League logos + country flags
  const { data: dbLeagues, error: lgErr } = await supabase
    .from("leagues")
    .select("id,name,country,logo,country_flag");
  if (lgErr) throw lgErr;

  const leagueRows = (dbLeagues || []).filter(
    (l: any) => !ONLY_LEAGUE || l.name === ONLY_LEAGUE
  );

  let leaguesProcessed = 0;
  const unmappedLeagues: string[] = [];
  const absentLeagues: string[] = [];

  for (const lg of leagueRows as any[]) {
    const apiId = LEAGUE_API_IDS[lg.name];
    if (!apiId) {
      unmappedLeagues.push(lg.name);
      console.log(`  ! no API-Football mapping for league "${lg.name}" — skipped`);
      continue;
    }
    const data = await apiFootball(`/leagues?id=${apiId}`);
    const entry = data?.response?.[0];
    if (!entry?.league) {
      absentLeagues.push(lg.name);
      console.log(`  ! /leagues?id=${apiId} (${lg.name}) returned nothing — league absent from API-Football`);
      continue;
    }
    const logo = entry.league.logo || null;
    const flag = entry.country?.flag || null;
    if (!DRY_RUN) {
      const { error } = await supabase
        .from("leagues")
        .update({ logo: logo ?? lg.logo, country_flag: flag ?? lg.country_flag })
        .eq("id", lg.id);
      if (error) console.warn(`  ! league update failed for ${lg.name}: ${error.message}`);
    }
    leaguesProcessed++;
    console.log(`  ✓ league ${lg.name} (api ${apiId}): logo=${logo ? "yes" : "no"} flag=${flag ? "yes" : "no"}`);
  }

  // 2) Squad lists -> global normalized-name -> logo map
  //    (teams move leagues and many DB rows have league_id NULL, so match globally)
  const logoByNorm = new Map<string, string>();
  const apiNameByNorm = new Map<string, string>();
  const squadSeasonByLeague = new Map<string, number>();
  const squadFailed: string[] = [];

  const squadLeagues = (dbLeagues || []).filter(
    (l: any) => LEAGUE_API_IDS[l.name] && (!ONLY_LEAGUE || l.name === ONLY_LEAGUE)
  );

  for (const lg of squadLeagues as any[]) {
    const apiId = LEAGUE_API_IDS[lg.name];
    let got = false;
    for (const season of SEASONS) {
      const data = await apiFootball(`/teams?league=${apiId}&season=${season}`);
      if (data?.errors && Object.keys(data.errors).length > 0) {
        console.log(`  - ${lg.name} season ${season}: API error ${JSON.stringify(data.errors)}`);
        continue;
      }
      if (Array.isArray(data?.response) && data.response.length > 0) {
        let added = 0;
        for (const row of data.response) {
          const team = row?.team;
          if (!team?.name || !team?.logo) continue;
          const norm = normalizeTeamName(team.name);
          if (norm && !logoByNorm.has(norm)) {
            logoByNorm.set(norm, team.logo);
            apiNameByNorm.set(norm, team.name);
            added++;
          }
        }
        squadSeasonByLeague.set(lg.name, season);
        console.log(`  ✓ ${lg.name}: ${added} new teams (season ${season})`);
        got = true;
        break;
      }
    }
    if (!got) {
      squadFailed.push(lg.name);
      console.log(`  ! ${lg.name}: no team list from API-Football (seasons ${SEASONS.join("/")})`);
    }
  }
  console.log(`  Global API team map: ${logoByNorm.size} normalized names`);

  // 3) Match every DB team lacking a logo
  let teamsUpdated = 0;
  let teamsAlready = 0;
  const unmatched: { league: string; name: string }[] = [];
  const notInApiSquads: { league: string; name: string }[] = [];

  const { data: allTeams, error: tErr } = await supabase
    .from("teams")
    .select("id,canonical_name,logo,league_id")
    .is("logo", null);
  if (tErr) throw tErr;

  const leagueNameById = new Map<string, string>();
  for (const l of (dbLeagues || []) as any[]) leagueNameById.set(l.id, l.name);

  console.log(`  ${allTeams?.length ?? 0} DB teams without logo`);

  let processed = 0;
  for (const t of (allTeams || []) as any[]) {
    processed++;
    if (processed % 25 === 0) console.log(`    … ${processed}/${allTeams?.length} teams checked, ${teamsUpdated} logos set`);
    const norm = normalizeTeamName(t.canonical_name || "");
    let logo = logoByNorm.get(norm) || null;
    if (!logo && USE_TSD) {
      logo = await thesportsdbLogo(t.canonical_name);
      if (logo) console.log(`    ~ TSD fallback matched ${t.canonical_name}`);
    }
    if (logo) {
      teamsUpdated++;
      if (!DRY_RUN) {
        const { error } = await supabase.from("teams").update({ logo }).eq("id", t.id);
        if (error) console.warn(`    ! update failed for ${t.canonical_name}: ${error.message}`);
      }
    } else {
      unmatched.push({
        league: leagueNameById.get(t.league_id || "") || "(no league)",
        name: t.canonical_name,
      });
      if (norm && !apiNameByNorm.has(norm)) {
        notInApiSquads.push({
          league: leagueNameById.get(t.league_id || "") || "(no league)",
          name: t.canonical_name,
        });
      }
    }
  }

  const { count: preExisting } = await supabase
    .from("teams")
    .select("id", { count: "exact", head: true })
    .not("logo", "is", null);
  teamsAlready = (preExisting ?? 0) - (DRY_RUN ? 0 : teamsUpdated);

  // 4) Coverage report
  const { count: totalTeams } = await supabase
    .from("teams")
    .select("id", { count: "exact", head: true });
  const { count: withLogo } = await supabase
    .from("teams")
    .select("id", { count: "exact", head: true })
    .not("logo", "is", null);
  const { count: totalLeagues } = await supabase
    .from("leagues")
    .select("id", { count: "exact", head: true });
  const { count: leaguesWithLogo } = await supabase
    .from("leagues")
    .select("id", { count: "exact", head: true })
    .not("logo", "is", null);
  const { count: leaguesWithFlag } = await supabase
    .from("leagues")
    .select("id", { count: "exact", head: true })
    .not("country_flag", "is", null);

  console.log("\n===== COVERAGE =====");
  console.log(`Teams with logo:  ${withLogo ?? "?"} / ${totalTeams ?? "?"} (+${teamsUpdated} this run)`);
  console.log(`Leagues w/ logo:  ${leaguesWithLogo ?? "?"} / ${totalLeagues ?? "?"} (${leaguesProcessed} processed)`);
  console.log(`Leagues w/ flag:  ${leaguesWithFlag ?? "?"} / ${totalLeagues ?? "?"}`);
  if (unmappedLeagues.length) console.log(`Unmapped leagues: ${unmappedLeagues.join(", ")}`);
  if (absentLeagues.length) console.log(`Absent from API:  ${absentLeagues.join(", ")}`);
  if (squadFailed.length) console.log(`No squad list:    ${squadFailed.join(", ")}`);
  console.log(`Unmatched teams:  ${unmatched.length}`);
  const byLeague = new Map<string, string[]>();
  for (const u of unmatched) {
    if (!byLeague.has(u.league)) byLeague.set(u.league, []);
    byLeague.get(u.league)!.push(u.name);
  }
  for (const [lg, names] of [...byLeague.entries()].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`  ${lg} (${names.length}): ${names.slice(0, 15).join(", ")}${names.length > 15 ? " …" : ""}`);
  }
  console.log(`\nDB teams not present in any API-Football squad list: ${notInApiSquads.length}`);
  for (const u of notInApiSquads.slice(0, 60)) {
    console.log(`  ${u.league}: ${u.name}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
