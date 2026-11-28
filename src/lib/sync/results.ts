/**
 * Results / score ingestion.
 *
 * The Odds API (our fixture provider) supplies odds only — no scores — so
 * finished matches never reached the DB and every prediction stayed
 * "pending" forever. This module pulls FINAL SCORES from free sources and
 * writes them onto our existing `fixtures` rows.
 *
 * Primary source: ESPN public scoreboard API (no key required):
 *   GET https://site.api.espn.com/apis/site/v2/sports/soccer/{slug}/scoreboard?dates=YYYYMMDD
 * Verified coverage (2026-11 probe) for every league we track:
 *   eng.1 (EPL), esp.1 (La Liga), ger.1 (Bundesliga), ita.1 (Serie A),
 *   fra.1 (Ligue 1), ned.1 (Eredivisie), por.1 (Primeira Liga),
 *   bra.1 (Brasileirão), usa.1 (MLS), uefa.champions (Champions League).
 *
 * Matching contract (never write a score we're not confident about):
 *   - same league (resolved via league_external_ids 'the-odds-api' sport key
 *     → ESPN slug, with a league-name fallback)
 *   - BOTH team names must match after normalizeTeamName() alias resolution
 *     (score >= 0.6 each — same threshold the odds/fixture syncs use)
 *   - kickoff within ±6h (vendor kickoff times drift a few hours; league +
 *     both-teams + window makes a wrong pairing essentially impossible)
 *   - ambiguous candidates (two fixtures equally plausible) are skipped
 *     and logged, never force-matched.
 */

import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { normalizeTeamName } from "@/lib/football/team-normalizer";

// Lazy client — module must stay importable in tests/contexts without env.
let _supabase: ReturnType<typeof createClient<Database>> | null = null;
function supabaseAdmin() {
  if (!_supabase) {
    _supabase = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL || "",
      process.env.SUPABASE_SERVICE_ROLE_KEY || ""
    );
  }
  return _supabase;
}

// ─── League → ESPN slug mapping ─────────────────────────────────────────

/** The Odds API sport key (league_external_ids.external_id) → ESPN slug. */
export const ODDS_KEY_TO_ESPN_SLUG: Record<string, string> = {
  soccer_epl: "eng.1",
  soccer_spain_la_liga: "esp.1",
  soccer_germany_bundesliga: "ger.1",
  soccer_italy_serie_a: "ita.1",
  soccer_france_ligue_one: "fra.1",
  soccer_netherlands_eredivisie: "ned.1",
  soccer_portugal_primeira_liga: "por.1",
  soccer_brazil_campeonato: "bra.1",
  soccer_usa_mls: "usa.1",
  soccer_uefa_champs_league: "uefa.champions",
};

/** Fallback: normalized league name → ESPN slug (exact match only). */
export const LEAGUE_NAME_TO_ESPN_SLUG: Record<string, string> = {
  "premier league": "eng.1",
  "la liga": "esp.1",
  laliga: "esp.1",
  bundesliga: "ger.1",
  "serie a": "ita.1",
  "ligue 1": "fra.1",
  eredivisie: "ned.1",
  "primeira liga": "por.1",
  brasileirao: "bra.1",
  "campeonato brasileiro": "bra.1",
  mls: "usa.1",
  "champions league": "uefa.champions",
  "uefa champions league": "uefa.champions",
};

// ─── Types ──────────────────────────────────────────────────────────────

export type FixtureStatus =
  | "scheduled"
  | "live"
  | "halftime"
  | "finished"
  | "postponed"
  | "cancelled";

export interface ResultFixture {
  id: string;
  league_id: string | null;
  kickoff_time: string | null;
  status: string | null;
  home_team: { canonical_name: string | null } | null;
  away_team: { canonical_name: string | null } | null;
}

export type ScoreOutcome =
  | "finished"
  | "postponed"
  | "cancelled"
  | "live"
  | "scheduled";

export interface ScoreEvent {
  source: "espn";
  /** Our league_id this event was fetched under. */
  leagueId: string;
  espnEventId: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  kickoffTime: string; // ISO
  outcome: ScoreOutcome;
}

export interface MatchOutcome {
  fixture: ResultFixture;
  event: ScoreEvent;
}

export interface MatchReport {
  matches: MatchOutcome[];
  /** Fixtures with no corresponding source event. */
  unmatchedFixtures: ResultFixture[];
  /** Source events that matched no fixture. */
  unmatchedEvents: ScoreEvent[];
  /** Candidate sets too ambiguous to settle safely. */
  ambiguous: Array<{ fixture: ResultFixture; event: ScoreEvent; reason: string }>;
}

export interface SyncResultsStats {
  success: boolean;
  window: { from: string; to: string };
  fixturesConsidered: number;
  leaguesResolved: number;
  espnRequests: number;
  espnEventsSeen: number;
  fixturesUpdated: number;
  fixturesFinished: number;
  fixturesPostponed: number;
  fixturesCancelled: number;
  unmatchedFixtures: number;
  unmatchedEvents: number;
  ambiguous: number;
  unmatchedFixtureIds: string[];
  errors: string[];
}

// ─── Constants ──────────────────────────────────────────────────────────

const ESPM_BASE =
  "https://site.api.espn.com/apis/site/v2/sports/soccer";
const REQUEST_DELAY_MS = 300;
/** Both teams must individually clear this score to be a candidate. */
const TEAM_MATCH_THRESHOLD = 0.6;
/** Kickoff drift tolerance between our fixture and the source event. */
export const MATCH_WINDOW_MS = 6 * 60 * 60 * 1000; // ±6h
const DAY_MS = 24 * 60 * 60 * 1000;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Pure helpers (unit-tested) ─────────────────────────────────────────

/** Normalize a league name for exact-match lookup: lowercase, no accents,
 *  punctuation → spaces, collapsed. */
export function normalizeLeagueName(name: string): string {
  return (name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Resolve a league to an ESPN slug: provider sport key first, then name. */
export function espnSlugForLeague(
  leagueName: string | null | undefined,
  sportKey?: string | null
): string | null {
  if (sportKey && ODDS_KEY_TO_ESPN_SLUG[sportKey]) {
    return ODDS_KEY_TO_ESPN_SLUG[sportKey];
  }
  if (leagueName) {
    return LEAGUE_NAME_TO_ESPN_SLUG[normalizeLeagueName(leagueName)] || null;
  }
  return null;
}

/**
 * Confidence (0..1) between two team names after alias-aware normalization.
 * Identical normalized keys score 1; otherwise token Jaccard + a
 * substring-containment bonus ("real racing club" ⊂ "real racing club de
 * santander"). Same scoring shape as src/lib/sync/odds.ts teamKeyScore.
 */
export function teamMatchScore(a: string, b: string): number {
  const ka = normalizeTeamName(a) || (a || "").toLowerCase().trim();
  const kb = normalizeTeamName(b) || (b || "").toLowerCase().trim();
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const at = new Set(ka.split(" ").filter(Boolean));
  const bt = new Set(kb.split(" ").filter(Boolean));
  let inter = 0;
  for (const t of at) if (bt.has(t)) inter++;
  const union = at.size + bt.size - inter;
  const jaccard = union ? inter / union : 0;
  const containment = ka.includes(kb) || kb.includes(ka) ? 0.4 : 0;
  // Token-subset containment: "racing santander" ⊂ "real racing club de
  // santander" — ESPN uses short club names where our canonical names are
  // verbose. Guarded by the per-team threshold + uniqueness check.
  const subset =
    (at.size <= bt.size && [...at].every((t) => bt.has(t))) ||
    (bt.size <= at.size && [...bt].every((t) => at.has(t)));
  const subsetBonus = subset && at.size !== bt.size ? 0.4 : 0;
  return Math.min(1, jaccard + Math.max(containment, subsetBonus));
}

function parseScore(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function mapEspnOutcome(statusType: any): ScoreOutcome {
  const name = String(statusType?.name || "").toUpperCase();
  const state = String(statusType?.state || "").toLowerCase();
  if (statusType?.completed === true || name.includes("FULL_TIME") || name.includes("FINAL")) {
    return "finished";
  }
  if (name.includes("POSTPONED")) return "postponed";
  if (name.includes("CANCELLED") || name.includes("CANCELED")) return "cancelled";
  if (state === "in" || name.includes("HALF") || name.includes("EXTRA")) return "live";
  return "scheduled";
}

/**
 * Parse an ESPN scoreboard response into normalized ScoreEvents.
 * Events missing team names or kickoff are dropped; finished events keep
 * null scores if ESPN didn't provide them (caller decides whether to write).
 */
export function parseEspnScoreboard(
  json: any,
  leagueId: string
): ScoreEvent[] {
  const events: ScoreEvent[] = [];
  const list = Array.isArray(json?.events) ? json.events : [];

  for (const e of list) {
    try {
      const comps = e?.competitions?.[0]?.competitors;
      if (!Array.isArray(comps) || comps.length < 2) continue;
      const home = comps.find((c: any) => c?.homeAway === "home") || comps[0];
      const away = comps.find((c: any) => c?.homeAway === "away") || comps[1];
      const homeName =
        home?.team?.displayName ||
        home?.team?.shortDisplayName ||
        home?.team?.name;
      const awayName =
        away?.team?.displayName ||
        away?.team?.shortDisplayName ||
        away?.team?.name;
      const kickoff = e?.date || e?.competitions?.[0]?.date;
      if (!homeName || !awayName || !kickoff) continue;

      const outcome = mapEspnOutcome(e?.status?.type || e?.competitions?.[0]?.status?.type);
      events.push({
        source: "espn",
        leagueId,
        espnEventId: String(e?.id || ""),
        homeTeam: String(homeName),
        awayTeam: String(awayName),
        homeScore: parseScore(home?.score),
        awayScore: parseScore(away?.score),
        kickoffTime: new Date(kickoff).toISOString(),
        outcome,
      });
    } catch {
      // malformed event — skip
    }
  }
  return events;
}

/**
 * Match source events to our fixtures. Pure — no I/O.
 * fixtures must already be scoped to the same leagueId as the events
 * (caller groups by league before calling).
 */
export function matchEventsToFixtures(
  events: ScoreEvent[],
  fixtures: ResultFixture[],
  windowMs: number = MATCH_WINDOW_MS
): MatchReport {
  const matches: MatchOutcome[] = [];
  const unmatchedEvents: ScoreEvent[] = [];
  const ambiguous: MatchReport["ambiguous"] = [];
  const claimedFixtures = new Set<string>();
  const matchedFixtureIds = new Set<string>();

  const openFixtures = fixtures.filter(
    (f) => f.status !== "finished" && f.status !== "cancelled"
  );

  for (const event of events) {
    // Only terminal-ish outcomes can settle a fixture.
    if (event.outcome === "live" || event.outcome === "scheduled") {
      unmatchedEvents.push(event);
      continue;
    }

    const eventKickoff = new Date(event.kickoffTime).getTime();
    if (!Number.isFinite(eventKickoff)) {
      unmatchedEvents.push(event);
      continue;
    }

    interface Cand {
      fixture: ResultFixture;
      delta: number;
      teamScore: number;
    }
    const candidates: Cand[] = [];

    for (const f of openFixtures) {
      if (claimedFixtures.has(f.id)) continue;
      const fk = f.kickoff_time ? new Date(f.kickoff_time).getTime() : NaN;
      if (!Number.isFinite(fk)) continue;
      const delta = Math.abs(fk - eventKickoff);
      if (delta > windowMs) continue;

      const homeName = f.home_team?.canonical_name || "";
      const awayName = f.away_team?.canonical_name || "";
      const hs = teamMatchScore(event.homeTeam, homeName);
      const as = teamMatchScore(event.awayTeam, awayName);
      if (hs < TEAM_MATCH_THRESHOLD || as < TEAM_MATCH_THRESHOLD) continue;

      candidates.push({ fixture: f, delta, teamScore: hs + as });
    }

    if (candidates.length === 0) {
      unmatchedEvents.push(event);
      continue;
    }

    candidates.sort((a, b) => b.teamScore - a.teamScore || a.delta - b.delta);
    const top = candidates[0];
    const second = candidates[1];

    // Ambiguity guard: a second candidate is only acceptable when it is
    // strictly worse on team-name score, or equal-score but clearly
    // farther away in kickoff time (>30min separation).
    let accept = true;
    if (second) {
      if (second.teamScore > top.teamScore) accept = false;
      else if (
        second.teamScore === top.teamScore &&
        second.delta - top.delta <= 30 * 60 * 1000
      ) {
        accept = false;
      }
    }

    if (!accept) {
      ambiguous.push({
        fixture: top.fixture,
        event,
        reason: `ambiguous: ${candidates.length} candidate fixtures within window`,
      });
      unmatchedEvents.push(event);
      continue;
    }

    matches.push({ fixture: top.fixture, event });
    claimedFixtures.add(top.fixture.id);
    matchedFixtureIds.add(top.fixture.id);
  }

  const unmatchedFixtures = openFixtures.filter(
    (f) => !matchedFixtureIds.has(f.id) && !claimedFixtures.has(f.id)
  );

  return { matches, unmatchedFixtures, unmatchedEvents, ambiguous };
}

// ─── ESPN fetch ─────────────────────────────────────────────────────────

/**
 * Fetch one ESPN scoreboard day. Returns parsed events tagged with our
 * leagueId. Throws on HTTP/parse failure (caller isolates per-league).
 */
export async function fetchEspnEvents(
  slug: string,
  yyyymmdd: string,
  leagueId: string
): Promise<ScoreEvent[]> {
  const url = `${ESPM_BASE}/${slug}/scoreboard?dates=${yyyymmdd}&limit=400`;
  const res = await fetch(url, {
    headers: { "User-Agent": "oddly-results-sync/1.0" },
  });
  if (!res.ok) {
    throw new Error(`ESPN ${slug} ${yyyymmdd}: HTTP ${res.status}`);
  }
  const json = await res.json();
  return parseEspnScoreboard(json, leagueId);
}

// ─── DB orchestration ───────────────────────────────────────────────────

interface LeagueContext {
  leagueId: string;
  leagueName: string | null;
  slug: string;
  fixtures: ResultFixture[];
}

/**
 * Sync final scores for fixtures whose kickoff falls in [from, to].
 *
 * @param daysBack  rolling window ending now (default 3) — used when
 *                  `from`/`to` are not given.
 * @param from/to   explicit ISO window (backfill).
 * @param dryRun    match + report but do not write to the DB.
 */
export async function syncRecentResults(opts: {
  daysBack?: number;
  from?: string;
  to?: string;
  dryRun?: boolean;
} = {}): Promise<SyncResultsStats> {
  const now = Date.now();
  const fromIso = opts.from
    ? new Date(opts.from).toISOString()
    : new Date(now - (opts.daysBack ?? 3) * DAY_MS).toISOString();
  const toIso = opts.to ? new Date(opts.to).toISOString() : new Date(now).toISOString();

  const stats: SyncResultsStats = {
    success: true,
    window: { from: fromIso, to: toIso },
    fixturesConsidered: 0,
    leaguesResolved: 0,
    espnRequests: 0,
    espnEventsSeen: 0,
    fixturesUpdated: 0,
    fixturesFinished: 0,
    fixturesPostponed: 0,
    fixturesCancelled: 0,
    unmatchedFixtures: 0,
    unmatchedEvents: 0,
    ambiguous: 0,
    unmatchedFixtureIds: [],
    errors: [],
  };

  // 1. Candidate fixtures: not yet in a terminal state, kickoff in window.
  const { data: fixtures, error: fixErr } = await supabaseAdmin()
    .from("fixtures")
    .select(
      `id, league_id, kickoff_time, status,
       home_team:teams!fixtures_home_team_id_fkey(canonical_name),
       away_team:teams!fixtures_away_team_id_fkey(canonical_name)`
    )
    .in("status", ["scheduled", "live", "halftime", "postponed"])
    .lte("kickoff_time", toIso)
    .gte("kickoff_time", fromIso);

  if (fixErr) {
    stats.success = false;
    stats.errors.push(`fixtures query failed: ${fixErr.message}`);
    return stats;
  }

  const rows = (fixtures || []) as unknown as ResultFixture[];
  stats.fixturesConsidered = rows.length;
  if (rows.length === 0) return stats;

  // 2. Resolve league → ESPN slug. Prefer league_external_ids sport keys
  //    (provider 'the-odds-api'), fall back to league names.
  const leagueIds = [...new Set(rows.map((f) => f.league_id).filter(Boolean))] as string[];
  const [{ data: leagues }, { data: extIds }] = await Promise.all([
    supabaseAdmin().from("leagues").select("id, name").in("id", leagueIds),
    supabaseAdmin()
      .from("league_external_ids")
      .select("league_id, external_id")
      .eq("provider", "the-odds-api")
      .in("league_id", leagueIds),
  ]);

  const leagueNameById = new Map((leagues || []).map((l: any) => [l.id, l.name as string]));
  const sportKeyByLeague = new Map((extIds || []).map((e: any) => [e.league_id, e.external_id as string]));

  const contexts = new Map<string, LeagueContext>();
  for (const f of rows) {
    if (!f.league_id) continue;
    if (contexts.has(f.league_id)) {
      contexts.get(f.league_id)!.fixtures.push(f);
      continue;
    }
    const slug = espnSlugForLeague(
      leagueNameById.get(f.league_id),
      sportKeyByLeague.get(f.league_id)
    );
    if (!slug) {
      stats.errors.push(
        `no ESPN slug for league ${leagueNameById.get(f.league_id) || f.league_id}`
      );
      continue;
    }
    contexts.set(f.league_id, {
      leagueId: f.league_id,
      leagueName: leagueNameById.get(f.league_id) || null,
      slug,
      fixtures: [f],
    });
  }
  stats.leaguesResolved = contexts.size;

  // 3. Per league: fetch scoreboard for every UTC date touched by its
  //    fixtures (±1 day buffer for vendor timezone grouping), then match.
  const todayUtc = new Date(now).toISOString().slice(0, 10).replace(/-/g, "");

  for (const ctx of contexts.values()) {
    // Unique ESPN dates needed: each fixture kickoff date ±1 day, capped at today.
    const dates = new Set<string>();
    for (const f of ctx.fixtures) {
      if (!f.kickoff_time) continue;
      const d = new Date(f.kickoff_time);
      for (const off of [-1, 0, 1]) {
        const dd = new Date(d.getTime() + off * DAY_MS)
          .toISOString()
          .slice(0, 10)
          .replace(/-/g, "");
        if (dd <= todayUtc) dates.add(dd);
      }
    }
    if (dates.size === 0) continue;

    const events: ScoreEvent[] = [];
    const sortedDates = [...dates].sort();
    for (let i = 0; i < sortedDates.length; i++) {
      const ymd = sortedDates[i];
      try {
        // One retry on transient failure.
        let evs: ScoreEvent[] = [];
        try {
          evs = await fetchEspnEvents(ctx.slug, ymd, ctx.leagueId);
        } catch (firstErr) {
          await sleep(REQUEST_DELAY_MS);
          evs = await fetchEspnEvents(ctx.slug, ymd, ctx.leagueId);
        }
        stats.espnRequests++;
        events.push(...evs);
      } catch (err) {
        stats.espnRequests++;
        stats.errors.push(
          `ESPN ${ctx.slug} ${ymd}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (i < sortedDates.length - 1) await sleep(REQUEST_DELAY_MS);
    }
    stats.espnEventsSeen += events.length;

    const report = matchEventsToFixtures(events, ctx.fixtures);
    stats.unmatchedEvents += report.unmatchedEvents.length;
    stats.unmatchedFixtures += report.unmatchedFixtures.length;
    stats.ambiguous += report.ambiguous.length;
    stats.unmatchedFixtureIds.push(
      ...report.unmatchedFixtures.map((f) => f.id)
    );
    for (const a of report.ambiguous) {
      stats.errors.push(
        `ambiguous match skipped: fixture ${a.fixture.id} (${a.fixture.home_team?.canonical_name} vs ${a.fixture.away_team?.canonical_name} @ ${a.fixture.kickoff_time}) — ${a.reason}`
      );
    }

    // 4. Apply updates.
    for (const { fixture, event } of report.matches) {
      const outcome = event.outcome;
      const patch: Record<string, unknown> = {
        status: outcome === "finished" ? "finished" : outcome,
        updated_at: new Date().toISOString(),
      };
      if (outcome === "finished") {
        if (event.homeScore !== null) patch.home_score = event.homeScore;
        if (event.awayScore !== null) patch.away_score = event.awayScore;
        stats.fixturesFinished++;
      } else if (outcome === "postponed") {
        stats.fixturesPostponed++;
      } else if (outcome === "cancelled") {
        stats.fixturesCancelled++;
      }

      if (!opts.dryRun) {
        const { error: updErr } = await supabaseAdmin()
          .from("fixtures")
          .update(patch as any)
          .eq("id", fixture.id);
        if (updErr) {
          stats.errors.push(`update fixture ${fixture.id}: ${updErr.message}`);
          continue;
        }
      }
      stats.fixturesUpdated++;
    }
  }

  console.log(
    `[RESULTS] window=${fromIso.slice(0, 10)}..${toIso.slice(0, 10)} ` +
      `fixtures=${stats.fixturesConsidered} leagues=${stats.leaguesResolved} ` +
      `espnReq=${stats.espnRequests} events=${stats.espnEventsSeen} ` +
      `updated=${stats.fixturesUpdated} (ft=${stats.fixturesFinished} ` +
      `post=${stats.fixturesPostponed} cxl=${stats.fixturesCancelled}) ` +
      `unmatchedFx=${stats.unmatchedFixtures} unmatchedEv=${stats.unmatchedEvents} ` +
      `ambiguous=${stats.ambiguous}`
  );

  return stats;
}
