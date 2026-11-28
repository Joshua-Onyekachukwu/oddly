/**
 * Team Venue Ingester (API-Football)
 *
 * Populates teams.venue_name / venue_city / venue_country / venue_lat /
 * venue_lng (migration 20261228000000_team_venues.sql).
 *
 * Data source: GET /teams?league={apiId}&season={2024,2023,2022} →
 * response[].team.{id,name,country,logo} + response[].venue.{id,name,city}.
 * Free plan restricts /teams?league&season to seasons 2022–2024; we try
 * 2024 → 2023 → 2022 per league and keep the FIRST season that returns a
 * squad list (same convention as scripts/ingest-logos.ts).
 *
 * Coordinates: API-Football does NOT expose venue lat/lng on the free plan
 * (/venues?id returns no coordinate fields — verified). We therefore resolve:
 *   venue_lat/lng = resolveVenueCoords({ venue_city, venue_country })
 * i.e. curated CITY_COORDS[city] → COUNTRY_CENTROIDS[country]. Accuracy:
 * city-level for ~180 covered cities, country-hub (~50–300 km error)
 * otherwise. See src/lib/football/travel.ts header.
 *
 * Matching: normalizeTeamName() on both sides (same as ingest-logos.ts).
 * A global normalized-name → venue map is built across all leagues because
 * teams move between leagues and many DB rows have league_id NULL.
 *
 * Side effect: writes data/apif-teams.json — a cache of every APIF team
 * seen ({apifTeamId, name, leagueName, season, venue}) reused by
 * scripts/ingest-managers.ts so it doesn't re-fetch squad lists.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/ingest-venues.ts
 *   (options: --delay 6500 --league "Premier League" --dry-run)
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import { normalizeTeamName } from "../src/lib/football/team-normalizer";
import { resolveVenueCoords } from "../src/lib/football/travel";

// ─── Config ────────────────────────────────────────────────────────────────

const API_BASE = "https://v3.football.api-sports.io";
const SEASONS = [2024, 2023, 2022];
const RATE_LIMIT_WAIT_MS = 65_000;
const CACHE_PATH = path.join(__dirname, "..", "data", "apif-teams.json");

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
  // NPFL intentionally skipped — no API-Football coverage
};

const args = process.argv.slice(2);
function argVal(flag: string, fallback: string): string {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const DELAY_MS = parseInt(argVal("--delay", "6500"), 10);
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

// ─── HTTP ──────────────────────────────────────────────────────────────────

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

// ─── Cache types (shared with ingest-managers.ts) ──────────────────────────

export interface ApifTeamEntry {
  apifTeamId: number;
  name: string;
  country?: string | null;
  logo?: string | null;
  leagueName: string;
  leagueApiId: number;
  season: number;
  venue: {
    id?: number | null;
    name?: string | null;
    city?: string | null;
    country?: string | null;
  } | null;
}

function loadCache(): ApifTeamEntry[] {
  if (!fs.existsSync(CACHE_PATH)) return [];
  try {
    const j = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
    return Array.isArray(j?.teams) ? j.teams : [];
  } catch {
    return [];
  }
}

function saveCache(teams: ApifTeamEntry[]) {
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(CACHE_PATH, JSON.stringify({ teams }, null, 2));
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`Venue ingest — delay ${DELAY_MS}ms${DRY_RUN ? " [DRY RUN]" : ""}`);

  const { data: dbLeagues, error: lgErr } = await supabase
    .from("leagues")
    .select("id,name,country");
  if (lgErr) throw lgErr;

  const leagueRows = (dbLeagues || []).filter(
    (l: any) => LEAGUE_API_IDS[l.name] && (!ONLY_LEAGUE || l.name === ONLY_LEAGUE)
  );

  // Global normalized-name → venue map (first writer wins; 2024 preferred
  // because leagues are iterated in DB order but seasons tried newest-first).
  interface VenueInfo {
    venue_name: string | null;
    venue_city: string | null;
    venue_country: string | null;
    venue_lat: number | null;
    venue_lng: number | null;
  }
  const venueByNorm = new Map<string, VenueInfo>();
  const apifTeams: ApifTeamEntry[] = [];
  const seenApifIds = new Set<number>();
  const squadFailed: string[] = [];

  for (const lg of leagueRows as any[]) {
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
          const venue = row?.venue || null;
          if (!team?.name) continue;
          const norm = normalizeTeamName(team.name);
          if (!norm) continue;

          const venueCountry = venue?.country || team.country || lg.country || null;
          const coords = resolveVenueCoords({
            venue_city: venue?.city || null,
            venue_country: venueCountry,
          });
          const info: VenueInfo = {
            venue_name: venue?.name || null,
            venue_city: venue?.city || null,
            venue_country: venueCountry,
            venue_lat: coords?.lat ?? null,
            venue_lng: coords?.lng ?? null,
          };
          if (!venueByNorm.has(norm)) {
            venueByNorm.set(norm, info);
            added++;
          }

          // Cache APIF team id for ingest-managers.ts (dedupe by team id,
          // prefer the newest season entry).
          if (team.id != null && !seenApifIds.has(team.id)) {
            seenApifIds.add(team.id);
            apifTeams.push({
              apifTeamId: team.id,
              name: team.name,
              country: team.country || null,
              logo: team.logo || null,
              leagueName: lg.name,
              leagueApiId: apiId,
              season,
              venue: venue
                ? {
                    id: venue.id ?? null,
                    name: venue.name ?? null,
                    city: venue.city ?? null,
                    country: venue.country ?? null,
                  }
                : null,
            });
          }
        }
        console.log(`  ✓ ${lg.name}: ${added} new venue mappings (season ${season})`);
        got = true;
        break;
      }
    }
    if (!got) {
      squadFailed.push(lg.name);
      console.log(`  ! ${lg.name}: no team list from API-Football (seasons ${SEASONS.join("/")})`);
    }
  }
  console.log(`  Global API venue map: ${venueByNorm.size} normalized names, ${apifTeams.length} APIF teams`);

  // Merge into cache (keep existing entries for teams not seen this run).
  const cache = loadCache();
  const byId = new Map<number, ApifTeamEntry>();
  for (const t of cache) byId.set(t.apifTeamId, t);
  for (const t of apifTeams) byId.set(t.apifTeamId, t);
  const merged = [...byId.values()];
  if (!DRY_RUN) saveCache(merged);
  console.log(`  apif-teams cache: ${merged.length} teams → ${CACHE_PATH}`);

  // ── Match every DB team and update venue columns ─────────────────────
  const { data: allTeams, error: tErr } = await supabase
    .from("teams")
    .select("id,canonical_name,country,league_id,venue_name");
  if (tErr) throw tErr;

  const leagueNameById = new Map<string, string>();
  for (const l of (dbLeagues || []) as any[]) leagueNameById.set(l.id, l.name);

  let updated = 0;
  let alreadySet = 0;
  const unmatched: string[] = [];

  for (const t of (allTeams || []) as any[]) {
    const norm = normalizeTeamName(t.canonical_name || "");
    const info = venueByNorm.get(norm);
    if (!info) {
      unmatched.push(`${leagueNameById.get(t.league_id || "") || "(no league)"}: ${t.canonical_name}`);
      continue;
    }
    if (t.venue_name && t.venue_name === info.venue_name) {
      alreadySet++;
      continue;
    }
    updated++;
    if (!DRY_RUN) {
      const { error } = await supabase
        .from("teams")
        .update({
          venue_name: info.venue_name,
          venue_city: info.venue_city,
          venue_country: info.venue_country,
          venue_lat: info.venue_lat,
          venue_lng: info.venue_lng,
        })
        .eq("id", t.id);
      if (error) console.warn(`    ! update failed for ${t.canonical_name}: ${error.message}`);
    }
  }

  // ── Coverage report ──────────────────────────────────────────────────
  const { count: totalTeams } = await supabase
    .from("teams")
    .select("id", { count: "exact", head: true });
  const { count: withVenue } = await supabase
    .from("teams")
    .select("id", { count: "exact", head: true })
    .not("venue_name", "is", null);
  const { count: withCoords } = await supabase
    .from("teams")
    .select("id", { count: "exact", head: true })
    .not("venue_lat", "is", null);

  console.log("\n===== COVERAGE =====");
  console.log(`Teams with venue:   ${withVenue ?? "?"} / ${totalTeams ?? "?"} (+${updated} this run, ${alreadySet} unchanged)`);
  console.log(`Teams with coords:  ${withCoords ?? "?"} / ${totalTeams ?? "?"}`);
  if (squadFailed.length) console.log(`No squad list:      ${squadFailed.join(", ")}`);
  console.log(`Unmatched teams:    ${unmatched.length}`);
  for (const u of unmatched.slice(0, 60)) console.log(`  ${u}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
