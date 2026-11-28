/**
 * Fixture Weather Ingester (Open-Meteo forecast)
 *
 * Populates fixture_weather (migration 20261229000000_fixture_weather.sql)
 * for upcoming fixtures — same data source and approach as
 * worker/collect-weather.js (Open-Meteo, free, no API key, ~10k calls/day).
 *
 * For each fixture with kickoff in [now, now + DAYS_AHEAD]:
 *   - location = home team's teams.venue_lat/venue_lng (ingest-venues.ts),
 *     falling back to teams.country → COUNTRY_CENTROIDS, then league country
 *   - GET https://api.open-meteo.com/v1/forecast?...&hourly=
 *       temperature_2m,precipitation,wind_speed_10m,weather_code
 *       &timezone=UTC&forecast_days=16
 *   - pick the hourly slot nearest kickoff_time (UTC)
 *   - goal_weather_index via src/lib/football/weather.ts goalWeatherIndex()
 *   - conditions via wmoWeatherDescription()
 *
 * Fixtures are grouped by coordinate (2-dp grid) so one forecast call covers
 * every fixture at that venue. Open-Meteo forecast horizon is ~16 days, so
 * DAYS_AHEAD=14 keeps us inside it; fixtures beyond the horizon get no row.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/ingest-weather.ts
 *   (options: --days 14 --delay 150 --dry-run)
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import { goalWeatherIndex, wmoWeatherDescription } from "../src/lib/football/weather";
import { coordsForCountry, type LatLng } from "../src/lib/football/travel";

// ─── Config ────────────────────────────────────────────────────────────────

const DAYS_AHEAD = parseInt(process.argv.includes("--days")
  ? process.argv[process.argv.indexOf("--days") + 1]
  : "14", 10);
const DELAY_MS = parseInt(process.argv.includes("--delay")
  ? process.argv[process.argv.indexOf("--delay") + 1]
  : "150", 10);
const DRY_RUN = process.argv.includes("--dry-run");
const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";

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
const supabase = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchJSON(url: string, retries = 3): Promise<any> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "ODDLY-weather-ingest/1.0" },
      });
      if (res.status === 429) {
        await sleep(Math.pow(2, attempt + 1) * 2000);
        continue;
      }
      if (!res.ok) {
        if (attempt === retries) return null;
        await sleep(1000 * (attempt + 1));
        continue;
      }
      return await res.json();
    } catch (e) {
      if (attempt === retries) return null;
      await sleep(1000 * (attempt + 1));
    }
  }
  return null;
}

// ─── Types ─────────────────────────────────────────────────────────────────

interface FixtureRow {
  id: string;
  kickoff_time: string;
  home_team_id: string | null;
  league_id: string | null;
}

interface TeamRow {
  id: string;
  canonical_name: string | null;
  country: string | null;
  venue_lat: number | null;
  venue_lng: number | null;
  venue_city: string | null;
  venue_country: string | null;
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`Weather ingest — next ${DAYS_AHEAD} days${DRY_RUN ? " [DRY RUN]" : ""}`);

  const now = new Date();
  const horizon = new Date(now.getTime() + DAYS_AHEAD * 86400_000);

  // Upcoming scheduled fixtures (paginate — fixtures table is large).
  const fixtures: FixtureRow[] = [];
  {
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("fixtures")
        .select("id, kickoff_time, home_team_id, league_id")
        .eq("status", "scheduled")
        .gte("kickoff_time", now.toISOString())
        .lt("kickoff_time", horizon.toISOString())
        .order("kickoff_time", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error || !data || data.length === 0) {
        if (error) console.warn("fixtures query error:", error.message);
        break;
      }
      fixtures.push(...(data as FixtureRow[]));
      if (data.length < PAGE) break;
    }
  }
  console.log(`Upcoming fixtures in window: ${fixtures.length}`);
  if (fixtures.length === 0) return;

  // Teams involved (home sides only — weather is at the home venue).
  const teamIds = [...new Set(fixtures.map((f) => f.home_team_id).filter(Boolean))] as string[];
  const teamMap = new Map<string, TeamRow>();
  for (let i = 0; i < teamIds.length; i += 200) {
    const { data } = await supabase
      .from("teams")
      .select("id, canonical_name, country, venue_lat, venue_lng, venue_city, venue_country")
      .in("id", teamIds.slice(i, i + 200));
    for (const t of (data || []) as TeamRow[]) teamMap.set(t.id, t);
  }

  // League country fallback.
  const leagueIds = [...new Set(fixtures.map((f) => f.league_id).filter(Boolean))] as string[];
  const leagueCountry = new Map<string, string>();
  for (let i = 0; i < leagueIds.length; i += 200) {
    const { data } = await supabase
      .from("leagues")
      .select("id, country")
      .in("id", leagueIds.slice(i, i + 200));
    for (const l of (data || []) as any[]) leagueCountry.set(l.id, l.country);
  }

  function coordsForFixture(f: FixtureRow): { coords: LatLng; source: string } | null {
    const t = f.home_team_id ? teamMap.get(f.home_team_id) : undefined;
    if (t?.venue_lat != null && t?.venue_lng != null) {
      return { coords: { lat: t.venue_lat, lng: t.venue_lng }, source: "venue" };
    }
    // teams.country may be null; venue_country is the API venue country.
    const country = t?.venue_country || t?.country ||
      (f.league_id ? leagueCountry.get(f.league_id) : null);
    const c = coordsForCountry(country);
    if (c) return { coords: c, source: `country:${country}` };
    return null;
  }

  // Group fixtures by coordinate grid (~11 km cells).
  const groups = new Map<string, { coords: LatLng; source: string; fixtures: FixtureRow[] }>();
  let noCoords = 0;
  for (const f of fixtures) {
    const r = coordsForFixture(f);
    if (!r) {
      noCoords++;
      continue;
    }
    const key = `${r.coords.lat.toFixed(2)},${r.coords.lng.toFixed(2)}`;
    if (!groups.has(key)) groups.set(key, { coords: r.coords, source: r.source, fixtures: [] });
    groups.get(key)!.fixtures.push(f);
  }
  console.log(`Coord groups: ${groups.size} (fixtures without coords: ${noCoords})`);

  let written = 0;
  let apiFailures = 0;
  const fetchedAt = new Date().toISOString();

  for (const [key, g] of groups) {
    const url =
      `${OPEN_METEO}?latitude=${g.coords.lat}&longitude=${g.coords.lng}` +
      `&hourly=temperature_2m,precipitation,wind_speed_10m,weather_code` +
      `&timezone=UTC&forecast_days=16`;
    const data = await fetchJSON(url);
    await sleep(DELAY_MS);
    if (!data?.hourly?.time) {
      apiFailures++;
      console.warn(`  ! forecast failed for ${key} (${g.source})`);
      continue;
    }

    const times: string[] = data.hourly.time;
    const temps: (number | null)[] = data.hourly.temperature_2m || [];
    const precips: (number | null)[] = data.hourly.precipitation || [];
    const winds: (number | null)[] = data.hourly.wind_speed_10m || [];
    const codes: (number | null)[] = data.hourly.weather_code || [];

    const rows: any[] = [];
    for (const f of g.fixtures) {
      const kickMs = new Date(f.kickoff_time).getTime();
      // nearest hourly slot. Open-Meteo returns ISO local times; with
      // timezone=UTC they are UTC — append Z when no offset is present.
      let best = -1;
      let bestDiff = Infinity;
      for (let i = 0; i < times.length; i++) {
        const t = times[i].includes("+") || times[i].endsWith("Z")
          ? new Date(times[i]).getTime()
          : new Date(times[i] + "Z").getTime();
        const d = Math.abs(t - kickMs);
        if (d < bestDiff) { bestDiff = d; best = i; }
      }
      if (best < 0) continue;

      const temp = temps[best] ?? null;
      const precip = precips[best] ?? null;
      const wind = winds[best] ?? null;
      const code = codes[best] ?? null;
      const gwi = goalWeatherIndex({
        temp_c: temp,
        precipitation_mm: precip,
        wind_kmh: wind,
        weather_code: code,
      });

      rows.push({
        fixture_id: f.id,
        kickoff_temp_c: temp,
        precipitation_mm: precip,
        wind_kmh: wind,
        weather_code: code,
        conditions: wmoWeatherDescription(code),
        goal_weather_index: gwi,
        fetched_at: fetchedAt,
      });
    }

    if (rows.length === 0) continue;
    if (!DRY_RUN) {
      const { error } = await supabase
        .from("fixture_weather")
        .upsert(rows, { onConflict: "fixture_id" });
      if (error) {
        console.warn(`  ! upsert failed for ${key}: ${error.message}`);
        continue;
      }
    }
    written += rows.length;
    console.log(`  ✓ ${key} (${g.source}): ${rows.length} fixtures`);
  }

  const { count } = await supabase
    .from("fixture_weather")
    .select("fixture_id", { count: "exact", head: true });
  console.log(`\n===== DONE =====`);
  console.log(`rows written this run: ${written}  api failures: ${apiFailures}  no-coords skipped: ${noCoords}`);
  console.log(`fixture_weather total: ${count ?? "?"}`);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
