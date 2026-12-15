/**
 * API-Football daily enrichment — lineups & injury/team news.
 *
 * Free plan = 100 requests/day TOTAL, resets 00:00 UTC, shared with every
 * other API-Football caller in the codebase (fixture sync, etc.). This
 * module is the quota-conscious consumer:
 *
 *   - Hard daily budget (API_FOOTBALL_DAILY_BUDGET, default 90) tracked in
 *     the `api_usage_daily` table. Every outbound call is counted BEFORE
 *     it is made; when the budget is exhausted the run stops cleanly.
 *   - Priority order: (a) confirmed lineups for fixtures kicking off in
 *     the next LINEUP_WINDOW_MIN, (b) per-league injury lists for leagues
 *     with fixtures in the next FIXTURE_WINDOW_HOURS, (c) odds — skipped:
 *     API-Football odds endpoints are paid-plan only and The Odds API
 *     already covers odds.
 *   - One `/fixtures?from&to` call enumerates the whole window; per-fixture
 *     detail calls (`/fixtures?id=`) are only spent inside the lineup
 *     window, closest kickoff first.
 *
 * Results land in:
 *   - `fixture_enrichments` — official lineups JSONB keyed by
 *     api_fixture_id, linked to fixtures.id when a match is found.
 *   - `player_availability` — injuries/suspensions upserted in the same
 *     shape scripts/collect-injuries-enhanced.js writes, so the existing
 *     injury feature pipeline (team_injury_features → predictions) picks
 *     them up unchanged.
 */

import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  LEAGUE_IDS,
  getFixturesInRange,
  getFixtureById,
  getLeagueInjuries,
  type ApiFootballFixtureDetail,
  type ApiFootballInjuryItem,
  type ApiFootballLineup,
  type FootballFixture,
} from "@/lib/api/football";

const supabaseAdmin = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const PROVIDER = "api-football";

/** Hard cap on API-Football requests/day spent by THIS module. */
const DAILY_BUDGET = Math.max(
  1,
  Number(process.env.API_FOOTBALL_DAILY_BUDGET || 90)
);
/** How far ahead we look for fixtures (lineup + injury windows). */
const FIXTURE_WINDOW_HOURS = 36;
/** Official XIs publish ~1h before kickoff; fetch details inside this. */
const LINEUP_WINDOW_MIN = 100;
/** Tolerance when matching an API fixture to a DB fixture by kickoff. */
const KICKOFF_MATCH_TOLERANCE_MIN = 20;

// ── Types ────────────────────────────────────────────────────────────

export interface StoredLineup {
  formation: string | null;
  start_xi: Array<{
    player_id: number;
    name: string;
    number: number | null;
    pos: string | null;
    grid: string | null;
  }>;
  substitutes: Array<{
    player_id: number;
    name: string;
    number: number | null;
    pos: string | null;
    grid: string | null;
  }>;
}

export interface EnrichmentSummary {
  success: boolean;
  fixturesSeen: number;
  lineupsFetched: number;
  lineupsStored: number;
  injuriesFetched: number;
  injuriesUpserted: number;
  injuriesSkipped: number;
  requestsUsedToday: number;
  budgetRemaining: number;
  skippedReason?: string;
  errors: string[];
}

// ── Pure helpers (unit-tested) ───────────────────────────────────────

/** UTC day key (YYYY-MM-DD) — API-Football quota resets at 00:00 UTC. */
export function utcDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Map an API-Football injury record to our player_availability status.
 * API-Football `player.type` values include "Missing Fixture",
 * "Questionable", "Suspended"; `player.reason` is free text.
 */
export function mapApiInjuryStatus(item: ApiFootballInjuryItem): string {
  const text = `${item.player.type || ""} ${item.player.reason || ""}`.toLowerCase();
  if (text.includes("suspend") || text.includes("red card") || text.includes("yellow card")) {
    return "suspended";
  }
  if (text.includes("questionable") || text.includes("doubt") || text.includes("late fitness")) {
    return "doubtful";
  }
  if (text.includes("injur") || text.includes("knock") || text.includes("strain") ||
      text.includes("missing fixture")) {
    return "injured";
  }
  return "injured";
}

/** Normalize one API-Football lineup block into our StoredLineup shape. */
export function normalizeLineup(lineup: ApiFootballLineup): StoredLineup {
  const mapPlayer = (p: ApiFootballLineup["startXI"][number]) => ({
    player_id: p.player?.id ?? 0,
    name: p.player?.name ?? "",
    number: p.number ?? null,
    pos: p.pos ?? null,
    grid: p.grid ?? null,
  });
  return {
    formation: lineup.formation ?? null,
    start_xi: (lineup.startXI || []).map(mapPlayer),
    substitutes: (lineup.substitutes || []).map(mapPlayer),
  };
}

/**
 * Pick fixtures that should get a `/fixtures?id=` detail call for lineups:
 * not yet started, kicking off within (now, now + windowMin], sorted by
 * kickoff ascending (closest first — the priority queue).
 */
export function buildLineupTargets(
  fixtures: FootballFixture[],
  now: Date = new Date(),
  windowMin: number = LINEUP_WINDOW_MIN
): FootballFixture[] {
  const nowMs = now.getTime();
  const windowMs = windowMin * 60 * 1000;
  return fixtures
    .filter((f) => {
      const ts = f.fixture.timestamp * 1000;
      const status = f.fixture.status?.short;
      const started = ["1H", "HT", "2H", "ET", "P", "BT", "FT", "AET", "PEN"].includes(status);
      return !started && ts > nowMs && ts <= nowMs + windowMs;
    })
    .sort((a, b) => a.fixture.timestamp - b.fixture.timestamp);
}

/** Unique API-Football league ids present in a fixture list. */
export function leagueIdsInFixtures(fixtures: FootballFixture[]): number[] {
  return [...new Set(fixtures.map((f) => f.league?.id).filter((id) => !!id))];
}

// ── Quota tracking ───────────────────────────────────────────────────

async function getUsageToday(): Promise<number> {
  try {
    const { data, error } = await supabaseAdmin
      .from("api_usage_daily" as any)
      .select("requests")
      .eq("provider", PROVIDER)
      .eq("day", utcDay())
      .maybeSingle();
    if (error) {
      // Table may not exist yet (migration pending) — degrade gracefully.
      console.warn("[ENRICH] api_usage_daily read failed:", error.message);
      return 0;
    }
    return Number((data as any)?.requests ?? 0);
  } catch (err) {
    console.warn("[ENRICH] api_usage_daily read exception:", err);
    return 0;
  }
}

async function recordUsage(count: number): Promise<void> {
  if (count <= 0) return;
  const day = utcDay();
  try {
    const { data: existing } = await supabaseAdmin
      .from("api_usage_daily" as any)
      .select("requests")
      .eq("provider", PROVIDER)
      .eq("day", day)
      .maybeSingle();

    await supabaseAdmin.from("api_usage_daily" as any).upsert(
      {
        provider: PROVIDER,
        day,
        requests: Number((existing as any)?.requests ?? 0) + count,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "provider,day" }
    );
  } catch (err) {
    console.warn("[ENRICH] api_usage_daily write failed:", err);
  }
}

// ── DB matching ──────────────────────────────────────────────────────

interface DbFixtureLite {
  id: string;
  league_id: string | null;
  kickoff_time: string;
  external_id: string | null;
  provider: string | null;
}

/**
 * Match API-Football fixtures to our fixtures table.
 * Direct hit when provider='api-football' and external_id matches;
 * otherwise same-league kickoff within ±KICKOFF_MATCH_TOLERANCE_MIN.
 */
export function matchDbFixtures(
  apiFixtures: FootballFixture[],
  dbFixtures: DbFixtureLite[],
  apiLeagueToDbLeague: Map<number, string>
): Map<number, string> {
  const matches = new Map<number, string>();

  for (const api of apiFixtures) {
    const apiId = api.fixture.id;
    // 1. Direct external_id match (fixtures synced by sync/fixtures.ts)
    const direct = dbFixtures.find(
      (d) => d.provider === PROVIDER && d.external_id === String(apiId)
    );
    if (direct) {
      matches.set(apiId, direct.id);
      continue;
    }

    // 2. Same league + closest kickoff within tolerance
    const dbLeagueId = apiLeagueToDbLeague.get(api.league.id);
    if (!dbLeagueId) continue;
    const apiTs = api.fixture.timestamp * 1000;
    let best: DbFixtureLite | null = null;
    let bestDiff = Infinity;
    for (const d of dbFixtures) {
      if (d.league_id !== dbLeagueId) continue;
      const diff = Math.abs(new Date(d.kickoff_time).getTime() - apiTs);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = d;
      }
    }
    if (best && bestDiff <= KICKOFF_MATCH_TOLERANCE_MIN * 60 * 1000) {
      matches.set(apiId, best.id);
    }
  }

  return matches;
}

// ── Lineup storage ───────────────────────────────────────────────────

function extractLineups(
  detail: ApiFootballFixtureDetail
): { home: StoredLineup | null; away: StoredLineup | null } {
  let home: StoredLineup | null = null;
  let away: StoredLineup | null = null;
  for (const lu of detail.lineups || []) {
    const normalized = normalizeLineup(lu);
    if (lu.team?.id === detail.teams?.home?.id) home = normalized;
    else if (lu.team?.id === detail.teams?.away?.id) away = normalized;
  }
  return { home, away };
}

function hasConfirmedLineup(lineups: { home: StoredLineup | null; away: StoredLineup | null }): boolean {
  return !!(lineups.home?.start_xi?.length || lineups.away?.start_xi?.length);
}

// ── Injury upsert ────────────────────────────────────────────────────

async function loadExistingAvailability(): Promise<Map<string, string>> {
  // id lookup keyed by "team|player" (lowercased) so we update instead of dup.
  const map = new Map<string, string>();
  try {
    const { data, error } = await supabaseAdmin
      .from("player_availability")
      .select("id, player_name, team_name")
      .limit(10000);
    if (error) {
      console.warn("[ENRICH] player_availability read failed:", error.message);
      return map;
    }
    for (const row of (data || []) as any[]) {
      map.set(
        `${String(row.team_name).toLowerCase()}|${String(row.player_name).toLowerCase()}`,
        row.id
      );
    }
  } catch (err) {
    console.warn("[ENRICH] player_availability read exception:", err);
  }
  return map;
}

async function upsertInjuryItems(
  items: ApiFootballInjuryItem[],
  existing: Map<string, string>
): Promise<{ upserted: number; skipped: number }> {
  let upserted = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const item of items) {
    const playerName = item.player?.name;
    const teamName = item.team?.name;
    if (!playerName || !teamName) {
      skipped++;
      continue;
    }

    const key = `${teamName.toLowerCase()}|${playerName.toLowerCase()}`;
    const status = mapApiInjuryStatus(item);
    const record = {
      player_name: playerName,
      player_id: item.player?.id ?? null,
      team_name: teamName,
      team_id_api: item.team?.id ?? null,
      status: status as any,
      reason: item.player?.reason || item.player?.type || null,
      injury_type: item.player?.type || null,
      fixture_date: item.fixture?.date || null,
      league: item.league?.name || null,
      source: PROVIDER,
      fetched_at: now,
      updated_at: now,
    };

    const existingId = existing.get(key);
    try {
      if (existingId) {
        await supabaseAdmin
          .from("player_availability")
          .update(record as any)
          .eq("id", existingId);
      } else {
        const { data: inserted } = await supabaseAdmin
          .from("player_availability")
          .insert(record as any)
          .select("id")
          .single();
        if ((inserted as any)?.id) {
          existing.set(key, (inserted as any).id);
        }
      }
      upserted++;
    } catch (err) {
      skipped++;
      console.warn(
        `[ENRICH] injury upsert failed for ${playerName}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  return { upserted, skipped };
}

// ── Main entry ───────────────────────────────────────────────────────

/**
 * Run one enrichment pass. Safe to call hourly: idempotent upserts, and
 * the daily budget guard makes over-calling impossible.
 */
export async function runApiFootballEnrichment(): Promise<EnrichmentSummary> {
  const summary: EnrichmentSummary = {
    success: true,
    fixturesSeen: 0,
    lineupsFetched: 0,
    lineupsStored: 0,
    injuriesFetched: 0,
    injuriesUpserted: 0,
    injuriesSkipped: 0,
    requestsUsedToday: 0,
    budgetRemaining: 0,
    errors: [],
  };

  if (!process.env.API_FOOTBALL_KEY) {
    summary.success = false;
    summary.skippedReason = "API_FOOTBALL_KEY not configured";
    return summary;
  }

  let used = await getUsageToday();
  summary.requestsUsedToday = used;

  // Budget gate: every outbound call goes through `call()`, which refuses
  // once today's spend reaches DAILY_BUDGET.
  const call = async <T>(fn: () => Promise<T>, label: string): Promise<T | null> => {
    if (used >= DAILY_BUDGET) {
      summary.skippedReason = summary.skippedReason || "daily budget exhausted";
      return null;
    }
    try {
      const result = await fn();
      used++;
      await recordUsage(1);
      summary.requestsUsedToday = used;
      return result;
    } catch (err) {
      // Failed calls may still count against quota (API-Football bills
      // errored requests too) — record conservatively.
      used++;
      await recordUsage(1);
      summary.requestsUsedToday = used;
      const msg = err instanceof Error ? err.message : String(err);
      summary.errors.push(`${label}: ${msg}`);
      console.warn(`[ENRICH] ${label} failed:`, msg);
      return null;
    }
  };

  // ── 1 request: all fixtures in the next ~36h ──────────────────────
  const now = new Date();
  const from = utcDay(now);
  const toDate = new Date(now.getTime() + FIXTURE_WINDOW_HOURS * 3600 * 1000);
  const to = utcDay(toDate);

  const allFixtures = await call(
    () => getFixturesInRange(from, to),
    "fixtures?from&to"
  );
  if (!allFixtures) {
    summary.success = summary.errors.length === 0;
    summary.budgetRemaining = DAILY_BUDGET - used;
    return summary;
  }

  // Tracked leagues = built-in LEAGUE_IDS ∪ league_external_ids mappings.
  const trackedLeagueIds = new Set<number>(Object.values(LEAGUE_IDS));
  try {
    const { data: extIds } = await supabaseAdmin
      .from("league_external_ids")
      .select("external_id")
      .eq("provider", PROVIDER);
    for (const row of (extIds || []) as any[]) {
      const n = Number(row.external_id);
      if (Number.isFinite(n)) trackedLeagueIds.add(n);
    }
  } catch {
    // Mapping table optional — LEAGUE_IDS still applies.
  }

  const windowFixtures = allFixtures.filter((f) => {
    const ts = f.fixture.timestamp * 1000;
    return (
      trackedLeagueIds.has(f.league?.id) &&
      ts > now.getTime() - 3600 * 1000 && // ignore long-finished
      ts <= now.getTime() + FIXTURE_WINDOW_HOURS * 3600 * 1000
    );
  });
  summary.fixturesSeen = windowFixtures.length;

  // ── Match to DB fixtures (for fixture_id linkage) ─────────────────
  const apiLeagueToDbLeague = new Map<number, string>();
  const dbFixtures: DbFixtureLite[] = [];
  try {
    const { data: extRows } = await supabaseAdmin
      .from("league_external_ids")
      .select("league_id, external_id")
      .eq("provider", PROVIDER);
    for (const row of (extRows || []) as any[]) {
      const n = Number(row.external_id);
      if (Number.isFinite(n)) apiLeagueToDbLeague.set(n, row.league_id);
    }

    const { data: fxRows } = await supabaseAdmin
      .from("fixtures")
      .select("id, league_id, kickoff_time, external_id, provider")
      .gte("kickoff_time", new Date(now.getTime() - 3600 * 1000).toISOString())
      .lte(
        "kickoff_time",
        new Date(now.getTime() + FIXTURE_WINDOW_HOURS * 3600 * 1000).toISOString()
      )
      .eq("status", "scheduled");
    dbFixtures.push(...((fxRows || []) as DbFixtureLite[]));
  } catch (err) {
    summary.errors.push(
      `db fixture match setup: ${err instanceof Error ? err.message : err}`
    );
  }
  const apiToDbFixture = matchDbFixtures(windowFixtures, dbFixtures, apiLeagueToDbLeague);

  // Existing enrichment rows → skip fixtures that already have XIs.
  const existingEnrichments = new Map<number, { lineup_status: string | null }>();
  try {
    const apiIds = windowFixtures.map((f) => f.fixture.id);
    if (apiIds.length) {
      const { data: enrRows } = await supabaseAdmin
        .from("fixture_enrichments" as any)
        .select("api_fixture_id, lineup_status")
        .in("api_fixture_id", apiIds);
      for (const row of (enrRows || []) as any[]) {
        existingEnrichments.set(Number(row.api_fixture_id), {
          lineup_status: row.lineup_status,
        });
      }
    }
  } catch {
    // Table may not exist yet — treat as no prior enrichments.
  }

  // ── (a) Lineups — priority 1 ──────────────────────────────────────
  // Lineups can arrive embedded in the listing response on some plans;
  // anything inside the lineup window without confirmed XIs gets a
  // /fixtures?id= detail call, closest kickoff first.
  const lineupTargets = buildLineupTargets(windowFixtures, now);
  for (const target of lineupTargets) {
    if (used >= DAILY_BUDGET) break;

    const apiId = target.fixture.id;
    const embedded = (target as any).lineups as ApiFootballLineup[] | undefined;
    let lineups: { home: StoredLineup | null; away: StoredLineup | null } | null = null;

    if (Array.isArray(embedded) && embedded.length) {
      const detailLike = {
        ...target,
        lineups: embedded,
      } as ApiFootballFixtureDetail;
      lineups = extractLineups(detailLike);
    }

    if (!lineups || !hasConfirmedLineup(lineups)) {
      const prior = existingEnrichments.get(apiId);
      if (prior?.lineup_status === "available") continue; // already have XIs

      const detail = await call(() => getFixtureById(apiId), `fixture?id=${apiId}`);
      summary.lineupsFetched++;
      if (!detail) continue;
      lineups = extractLineups(detail);
    }

    const confirmed = lineups && hasConfirmedLineup(lineups);
    const fixtureId = apiToDbFixture.get(apiId) || null;
    try {
      await supabaseAdmin.from("fixture_enrichments" as any).upsert(
        {
          fixture_id: fixtureId,
          api_fixture_id: apiId,
          api_league_id: target.league?.id ?? null,
          home_team: target.teams?.home?.name ?? null,
          away_team: target.teams?.away?.name ?? null,
          kickoff_time: new Date(target.fixture.date).toISOString(),
          lineups: confirmed ? lineups : null,
          lineup_status: confirmed ? "available" : "not_published",
          fetched_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "api_fixture_id" }
      );
      if (confirmed) summary.lineupsStored++;
      existingEnrichments.set(apiId, {
        lineup_status: confirmed ? "available" : "not_published",
      });
    } catch (err) {
      summary.errors.push(
        `enrichment upsert ${apiId}: ${err instanceof Error ? err.message : err}`
      );
    }
  }

  // ── (b) Injuries per league — priority 2 ──────────────────────────
  // One /injuries?league= call covers every team in that league for the
  // whole window — far cheaper than per-team or per-fixture calls.
  const injuryLeagueIds = leagueIdsInFixtures(windowFixtures).sort((a, b) => a - b);
  const existingAvailability = await loadExistingAvailability();

  for (const leagueId of injuryLeagueIds) {
    if (used >= DAILY_BUDGET) break;

    const items = await call(
      () => getLeagueInjuries(leagueId),
      `injuries?league=${leagueId}`
    );
    if (!items) continue;
    summary.injuriesFetched += items.length;

    const { upserted, skipped } = await upsertInjuryItems(items, existingAvailability);
    summary.injuriesUpserted += upserted;
    summary.injuriesSkipped += skipped;
  }

  // ── (c) Odds — intentionally skipped ──────────────────────────────
  // API-Football odds endpoints require a paid plan; The Odds API
  // (src/lib/sync/odds.ts) is already the primary odds source.

  summary.budgetRemaining = DAILY_BUDGET - used;
  summary.success = summary.errors.length === 0 || summary.lineupsStored + summary.injuriesUpserted > 0;
  return summary;
}

/**
 * Read helper for future consumers: official confirmed lineups for a
 * fixture (from fixture_enrichments), or null when none published yet.
 */
export async function getOfficialLineups(
  fixtureId: string
): Promise<{ home: StoredLineup | null; away: StoredLineup | null } | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("fixture_enrichments" as any)
      .select("lineups, lineup_status")
      .eq("fixture_id", fixtureId)
      .eq("lineup_status", "available")
      .order("fetched_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    const lineups = (data as any).lineups;
    if (!lineups) return null;
    return {
      home: lineups.home ?? null,
      away: lineups.away ?? null,
    };
  } catch {
    return null;
  }
}
