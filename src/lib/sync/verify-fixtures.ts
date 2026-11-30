/**
 * Weekly fixture verification against ESPN scoreboards.
 *
 * Ported from scripts/verify-fixtures-espn.js. Upcoming fixtures come from
 * The Odds API and occasionally contain wrong team assignments or bogus
 * fixtures (real incidents: Inter Miami linked to Inter Milan, Man United
 * to Man City, a friendly mislabeled as MLS). This module compares our
 * scheduled fixtures for the next ~14 days against ESPN scoreboard events
 * for the fixture's date+league and reports mismatches.
 *
 * DETECTION ONLY — never auto-fixes or deletes fixtures; alerts go to
 * cron_alerts for manual repair (precedent: manual fixes in prod).
 *
 * Name matching uses the exact same normalization + alias table as the
 * original script: lowercase, accent-strip, punctuation → space, then an
 * equivalence-class lookup, then strict equality on both home and away.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  espnSlugForLeague,
  fetchEspnEvents,
  type ScoreEvent,
} from "@/lib/sync/results";

// ─── ESPN displayName → canonical equivalence classes ───────────────────
// Ported verbatim from scripts/verify-fixtures-espn.js. Both sides are
// normalized (lowercase, punctuation stripped) before lookup.

const ALIAS: Record<string, string> = {
  "manchester united": "man united", "man utd": "man united",
  "manchester city": "man city",
  "newcastle united": "newcastle", "wolverhampton wanderers": "wolves",
  "tottenham hotspur": "tottenham", "inter": "inter milan", "internazionale": "inter milan",
  "ac milan": "ac milan", "milan": "ac milan",
  "ssc napoli": "napoli", "as roma": "as roma", "roma": "as roma",
  "atalanta": "atalanta bc",
  "hellas verona": "hellas verona",
  "athletic club": "athletic bilbao", "athletic bilbao": "athletic bilbao",
  "atletico madrid": "atletico madrid",
  "psg": "paris saint-germain", "paris saint germain": "paris saint-germain",
  "losc lille": "lille", "ogc nice": "nice", "olympique lyon": "olympique lyonnais",
  "olympique lyonnais": "olympique lyonnais", "stade brestois": "stade brestois 29",
  "stade brestois 29": "stade brestois 29", "le havre ac": "le havre",
  "rc lens": "lens", "stade rennais": "rennes", "fc metz": "metz",
  "clermont foot": "clermont foot 63", "saint etienne": "saint-etienne",
  "bayern munchen": "bayern munich", "fc bayern munchen": "bayern munich",
  "bayern": "bayern munich", "bayer 04 leverkusen": "bayer leverkusen",
  "bayer leverkusen": "bayer leverkusen", "rb leipzig": "rb leipzig",
  "borussia dortmund": "borussia dortmund", "bvb": "borussia dortmund",
  "borussia monchengladbach": "m'gladbach", "m gladbach": "m'gladbach",
  "b m gladbach": "m'gladbach", "m'gladbach": "m'gladbach",
  "fc koln": "1. köln", "1 fc koln": "1. köln", "1. koln": "1. köln",
  "hamburger sv": "hamburger sv", "hsv": "hamburger sv",
  "sv werder bremen": "werder bremen", "werder bremen": "werder bremen",
  "fc schalke 04": "schalke 04", "mainz 05": "fsv mainz 05",
  "fsv mainz 05": "fsv mainz 05", "tsg hoffenheim": "tsg hoffenheim",
  "sc freiburg": "freiburg", "vfl wolfsburg": "vfl wolfsburg",
  "sc paderborn": "paderborn", "fc augsburg": "augsburg",
  "athletico pr": "atletico paranaense", "athletico-paranaense": "atletico paranaense",
  "athletico mg": "atletico mineiro", "atletico-mg": "atletico mineiro",
  "atletico mineiro": "atletico mineiro",
  "red bull bragantino sp": "bragantino-sp",
  "inter miami cf": "inter miami", "inter miami": "inter miami",
  "los angeles galaxy": "la galaxy", "la galaxy": "la galaxy",
  "los angeles fc": "la fc", "lafc": "la fc", "los angeles": "la fc",
  "charlotte fc": "charlotte", "chicago fire fc": "chicago fire",
  "houston dynamo": "houston dynamo", "san jose earthquakes": "san jose earthquakes",
  "philadelphia union": "philadelphia union",
  "new england revolution": "new england revolution",
  "cincinnati": "cincinnati", "nashville sc": "nashville", "nashville": "nashville",
  "nashville soccer club": "nashville", "columbus crew": "columbus crew",
  "columbus crew sc": "columbus crew", "st louis city sc": "st. louis city",
  "st louis city": "st. louis city", "vancouver whitecaps fc": "vancouver whitecaps",
  "vancouver whitecaps": "vancouver whitecaps", "dallas": "dallas", "fc dallas": "dallas",
  "real salt lake rsl": "real salt lake", "real salt lake": "real salt lake",
  "sporting cp": "sporting lisbon", "sl benfica": "benfica", "fc porto": "porto",
  "sc braga": "braga", "sporting braga": "braga", "estoril praia": "estoril",
  "vitoria de guimaraes": "vitoria", "vitoria sc": "vitoria",
  "famaliçao": "famalicão", "famaliacao": "famalicão", "cs maritimo": "cs maritimo",
  "estrela amadora": "estrela", "fenerbahce": "fenerbahce", "fenerbahçe": "fenerbahce",
  "club bruges": "club brugge", "slavia prague": "slavia praha",
  "shakhtar": "shakhtar donetsk", "lask linz": "lask", "viking": "viking fk",
  "feyenoord rotterdam": "feyenoord", "sabah": "sabah fk",
  "bodoglimt": "bodø/glimt", "bodo glimt": "bodø/glimt", "bodo/glimt": "bodø/glimt",
  "fc utrecht": "utrecht", "sc telstar": "telstar", "fc groningen": "groningen",
  "fc twente": "twente enschede", "ado den haag": "ado den haag",
  "nec": "nec nijmegen", "nec nijmegen": "nec nijmegen",
  "psv": "psv eindhoven", "psv eindhoven": "psv eindhoven",
  "az alkmaar": "az alkmaar", "willem ii": "willem ii",
  "gremio": "gremio", "sao paulo": "sao paulo", "corinthians": "corinthians",
  "fortaleza ec": "fortaleza",
  "goias": "goias", "goias esporte clube": "goias",
  "sport recife": "sport recife", "sport": "sport recife",
  "cuiaba": "cuiaba", "vasco da gama": "vasco da gama",
  "cruzeiro": "cruzeiro", "fluminense": "fluminense",
  "saopaulo": "sao paulo", "palmeiras": "palmeiras", "bahia": "bahia",
  "bragantino": "bragantino-sp", "red bull bragantino": "bragantino-sp",
  "grêmio": "gremio", "internacional": "internacional",
  "vitoria": "vitoria", "vitória": "vitoria",
};

/** Script-faithful normalization: lowercase, strip accents, punctuation →
 *  space, collapse whitespace, then equivalence-class alias lookup. */
function normTeamName(n: string | null | undefined): string {
  let s = (n || "").toLowerCase().trim();
  s = s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  s = s.replace(/[.'’\-]/g, " ").replace(/\s+/g, " ").trim();
  return ALIAS[s] || s;
}

// ─── Types ──────────────────────────────────────────────────────────────

export interface FixtureMismatch {
  fixtureId: string;
  league: string | null;
  kickoff: string | null;
  home: string | null;
  away: string | null;
  /** "no-slug" | "not-found" | "reversed" | "invalid-kickoff" */
  reason: string;
  /** Normalized names + which ESPN pairing was seen (for debugging). */
  detail?: string;
}

export interface VerifyFixturesReport {
  /** Scheduled fixtures in the window that were evaluated. */
  checked: number;
  /** Fixtures whose home/away pair was found on an ESPN scoreboard. */
  matched: number;
  mismatches: FixtureMismatch[];
  espnRequests: number;
  errors: string[];
}

// ─── Constants ──────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_DELAY_MS = 300;
const DEFAULT_DAYS_AHEAD = 14;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function utcDateStr(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

// ─── Main ───────────────────────────────────────────────────────────────

/**
 * Verify upcoming scheduled fixtures against ESPN scoreboards.
 * Read-only: never writes to the DB.
 */
export async function verifyUpcomingFixtures(
  supabase: SupabaseClient,
  opts: { daysAhead?: number; now?: Date } = {}
): Promise<VerifyFixturesReport> {
  const now = opts.now ?? new Date();
  const horizon = new Date(now.getTime() + (opts.daysAhead ?? DEFAULT_DAYS_AHEAD) * DAY_MS);
  const report: VerifyFixturesReport = {
    checked: 0,
    matched: 0,
    mismatches: [],
    espnRequests: 0,
    errors: [],
  };

  // 1. Upcoming scheduled fixtures (next ~14 days).
  const { data: fixtures, error: fxErr } = await supabase
    .from("fixtures")
    .select(
      "id, league_id, kickoff_time," +
        "home_team:teams!fixtures_home_team_id_fkey(canonical_name)," +
        "away_team:teams!fixtures_away_team_id_fkey(canonical_name)"
    )
    .eq("status", "scheduled")
    .gte("kickoff_time", now.toISOString())
    .lt("kickoff_time", horizon.toISOString())
    .order("kickoff_time");

  if (fxErr) {
    report.errors.push(`fixtures query: ${fxErr.message}`);
    return report;
  }

  const rows = (fixtures || []) as any[];
  report.checked = rows.length;
  if (rows.length === 0) return report;

  // 2. Resolve league → ESPN slug: league_external_ids 'the-odds-api' sport
  //    key first (same as results sync), league name fallback.
  const leagueIds = [...new Set(rows.map((f) => f.league_id).filter(Boolean))] as string[];
  const [{ data: leagues }, { data: extIds }] = await Promise.all([
    leagueIds.length
      ? supabase.from("leagues").select("id, name").in("id", leagueIds)
      : Promise.resolve({ data: [] as any[] }),
    leagueIds.length
      ? supabase
          .from("league_external_ids")
          .select("league_id, external_id")
          .eq("provider", "the-odds-api")
          .in("league_id", leagueIds)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const leagueNameById = new Map<string, string>(
    (leagues || []).map((l: any) => [l.id, l.name as string])
  );
  const sportKeyByLeague = new Map<string, string>(
    (extIds || []).map((e: any) => [e.league_id, e.external_id as string])
  );

  interface Ctx {
    leagueId: string;
    leagueName: string | null;
    slug: string;
    fixtures: any[];
  }
  const contexts = new Map<string, Ctx>();
  const slugless: any[] = [];

  for (const f of rows) {
    if (!f.league_id) {
      slugless.push(f);
      continue;
    }
    if (contexts.has(f.league_id)) {
      contexts.get(f.league_id)!.fixtures.push(f);
      continue;
    }
    const leagueName = leagueNameById.get(f.league_id) || null;
    const slug = espnSlugForLeague(leagueName, sportKeyByLeague.get(f.league_id));
    if (!slug) {
      slugless.push(f);
      continue;
    }
    contexts.set(f.league_id, { leagueId: f.league_id, leagueName, slug, fixtures: [f] });
  }

  for (const f of slugless) {
    report.mismatches.push({
      fixtureId: f.id,
      league: leagueNameById.get(f.league_id) || null,
      kickoff: f.kickoff_time || null,
      home: f.home_team?.canonical_name || null,
      away: f.away_team?.canonical_name || null,
      reason: "no-slug",
      detail: `no ESPN slug for league ${leagueNameById.get(f.league_id) || f.league_id || "null"}`,
    });
  }

  // 3. Per league: fetch the scoreboard for every UTC date touched by its
  //    fixtures (kickoff date ±1 day, same buffer as the script), cached
  //    per slug+date. ESPN errors are isolated per call.
  const boardCache = new Map<string, ScoreEvent[]>();

  async function board(slug: string, ymd: string, leagueId: string): Promise<ScoreEvent[]> {
    const key = `${slug}|${ymd}`;
    const hit = boardCache.get(key);
    if (hit) return hit;
    let events: ScoreEvent[] = [];
    try {
      events = await fetchEspnEvents(slug, ymd, leagueId);
      report.espnRequests++;
    } catch (err) {
      report.espnRequests++;
      report.errors.push(
        `ESPN ${slug} ${ymd}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    boardCache.set(key, events);
    await sleep(REQUEST_DELAY_MS);
    return events;
  }

  // 4. Compare each fixture's normalized home/away pair against the events
  //    on the scoreboards around its kickoff date.
  for (const ctx of contexts.values()) {
    for (const f of ctx.fixtures) {
      const league = ctx.leagueName;
      const home = f.home_team?.canonical_name || null;
      const away = f.away_team?.canonical_name || null;
      const kickoff = f.kickoff_time || null;

      const base = {
        fixtureId: f.id,
        league,
        kickoff,
        home,
        away,
      };

      const d = kickoff ? new Date(kickoff) : null;
      if (!d || Number.isNaN(d.getTime())) {
        report.mismatches.push({ ...base, reason: "invalid-kickoff" });
        continue;
      }

      let events: ScoreEvent[] = [];
      for (const off of [0, -1, 1]) {
        const dd = new Date(d.getTime() + off * DAY_MS);
        events = events.concat(await board(ctx.slug, utcDateStr(dd), ctx.leagueId));
      }

      const hn = normTeamName(home);
      const an = normTeamName(away);
      let found = false;
      let rev = false;
      for (const e of events) {
        const eh = normTeamName(e.homeTeam);
        const ea = normTeamName(e.awayTeam);
        if (eh === hn && ea === an) found = true;
        if (eh === an && ea === hn) rev = true;
      }

      if (found) {
        report.matched++;
      } else {
        report.mismatches.push({
          ...base,
          reason: rev ? "reversed" : "not-found",
          detail: `hn="${hn}" an="${an}"`,
        });
      }
    }
  }

  return report;
}
