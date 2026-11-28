/**
 * ODDLY Fixture Congestion / Rotation Risk — pure functions, no DB access.
 *
 * For each upcoming fixture, summarises each side's recent and upcoming
 * fixture load so prediction consumers can reason about rotation, fatigue
 * and midweek-European hangovers.
 *
 * Data notes (documented for consumers):
 *  - "matches" should contain ALL fixtures for the team (any status),
 *    excluding the fixture being assessed. Counts therefore include
 *    scheduled fixtures — they represent committed congestion.
 *  - `dailyMinutes` comes from player_appearances.minutes_played summed by
 *    match_date. As of the last ingest, appearance match_date coverage ends
 *    mid-2024, so minutes_14d is frequently 0 for current fixtures. The
 *    column degrades gracefully; appearance COUNT is not substituted
 *    automatically (consumers may prefer matches_14d instead).
 */

// ─── Types ────────────────────────────────────────────────────────────────

export interface CongestionMatch {
  /** ISO kickoff timestamp. */
  kickoffTime: string;
  /** Display/lookup name of the competition (used for European detection). */
  leagueName?: string | null;
  /** Explicit override; when omitted leagueName regex is used. */
  isEuropeanCompetition?: boolean;
}

export interface CongestionTeamContext {
  teamId: string;
  /** All other fixtures for this team (the assessed fixture excluded). */
  matches: CongestionMatch[];
  /**
   * Minutes played per calendar day (UTC, YYYY-MM-DD) over the relevant
   * window, summed from player_appearances. Omit/empty → minutes_14d = 0.
   */
  dailyMinutes?: Record<string, number> | null;
}

export interface CongestionFixtureContext {
  fixtureId: string;
  kickoffTime: string;
  /** League name of the fixture being assessed. */
  leagueName?: string | null;
  homeTeamId: string;
  awayTeamId: string;
  home: CongestionTeamContext;
  away: CongestionTeamContext;
}

export interface TeamCongestion {
  teamId: string;
  /** Matches in the 14 days strictly before kickoff. */
  matches14dBefore: number;
  /** Matches in the 14 days after kickoff (rotation lookahead). */
  matches14dAfter: number;
  /** Whole days between previous match and this kickoff (null if none). */
  turnaroundDays: number | null;
  /** European competition match within 4 days before a domestic fixture. */
  midweekEuropean: boolean;
  /** Total minutes played in the 14 days before kickoff (0 if no data). */
  minutes14d: number;
}

export interface FixtureCongestion {
  fixtureId: string;
  kickoffTime: string;
  home: TeamCongestion;
  away: TeamCongestion;
}

// ─── Constants ────────────────────────────────────────────────────────────

export const CONGESTION_WINDOW_DAYS = 14;
export const EUROPEAN_LOOKBACK_DAYS = 4;

const DAY_MS = 86_400_000;

/** UEFA club competitions whose midweek fixtures cause rotation risk. */
const EUROPEAN_LEAGUE_RE =
  /champions league|europa league|europa conference|conference league|uefa/i;

export function isEuropeanLeagueName(name?: string | null): boolean {
  return !!name && EUROPEAN_LEAGUE_RE.test(name);
}

function isEuropeanMatch(m: CongestionMatch): boolean {
  return m.isEuropeanCompetition ?? isEuropeanLeagueName(m.leagueName);
}

function parseTime(iso: string): number {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
}

// ─── Per-team computation ─────────────────────────────────────────────────

/**
 * Sum dailyMinutes whose YYYY-MM-DD key falls inside the 14 days before
 * kickoff. The window is [kickoff - 14d, start-of-kickoff-day): minutes
 * recorded ON the kickoff date itself are excluded (they belong to the
 * match being assessed or later fixtures).
 */
function sumMinutesInWindow(
  dailyMinutes: Record<string, number> | null | undefined,
  kickoffMs: number,
  windowMs: number
): number {
  if (!dailyMinutes) return 0;
  const kickoffDayStart = Math.floor(kickoffMs / DAY_MS) * DAY_MS;
  const startMs = kickoffMs - windowMs;
  let total = 0;
  for (const [day, mins] of Object.entries(dailyMinutes)) {
    const t = parseTime(`${day}T00:00:00.000Z`);
    if (Number.isFinite(t) && t >= startMs && t < kickoffDayStart) {
      total += Number(mins) || 0;
    }
  }
  return total;
}

/**
 * Compute congestion metrics for one team relative to one fixture kickoff.
 * `fixtureIsDomestic` suppresses the midweek_european flag when the assessed
 * fixture is itself a European competition match.
 */
export function computeTeamCongestion(
  team: CongestionTeamContext,
  kickoffTime: string,
  fixtureIsDomestic: boolean
): TeamCongestion {
  const ko = parseTime(kickoffTime);
  const windowMs = CONGESTION_WINDOW_DAYS * DAY_MS;
  const euroMs = EUROPEAN_LOOKBACK_DAYS * DAY_MS;

  if (!Number.isFinite(ko)) {
    return {
      teamId: team.teamId,
      matches14dBefore: 0,
      matches14dAfter: 0,
      turnaroundDays: null,
      midweekEuropean: false,
      minutes14d: 0,
    };
  }

  const before: number[] = [];
  const after: number[] = [];
  let prevEuropeanInWindow = false;

  for (const m of team.matches) {
    const t = parseTime(m.kickoffTime);
    if (!Number.isFinite(t) || t === ko) continue;
    if (t < ko) {
      if (ko - t <= windowMs) before.push(t);
      // European fixture within 4 days before this (domestic) fixture.
      if (fixtureIsDomestic && isEuropeanMatch(m) && ko - t <= euroMs) {
        prevEuropeanInWindow = true;
      }
    } else if (t - ko <= windowMs) {
      after.push(t);
    }
  }

  before.sort((a, b) => a - b);
  const prev = before.length ? before[before.length - 1] : null;
  const turnaroundDays = prev != null ? Math.floor((ko - prev) / DAY_MS) : null;

  return {
    teamId: team.teamId,
    matches14dBefore: before.length,
    matches14dAfter: after.length,
    turnaroundDays,
    midweekEuropean: fixtureIsDomestic && prevEuropeanInWindow,
    minutes14d: sumMinutesInWindow(team.dailyMinutes, ko, windowMs),
  };
}

/**
 * Compute congestion for both sides of a fixture. Returns the flat row
 * shape matching the fixture_congestion table.
 */
export function computeFixtureCongestion(ctx: CongestionFixtureContext): {
  fixture_id: string;
  home_matches_14d: number;
  away_matches_14d: number;
  home_turnaround_days: number | null;
  away_turnaround_days: number | null;
  home_midweek_european: boolean;
  away_midweek_european: boolean;
  home_minutes_14d: number;
  away_minutes_14d: number;
} {
  const isDomestic = !isEuropeanLeagueName(ctx.leagueName);
  const home = computeTeamCongestion(ctx.home, ctx.kickoffTime, isDomestic);
  const away = computeTeamCongestion(ctx.away, ctx.kickoffTime, isDomestic);
  return {
    fixture_id: ctx.fixtureId,
    home_matches_14d: home.matches14dBefore,
    away_matches_14d: away.matches14dBefore,
    home_turnaround_days: home.turnaroundDays,
    away_turnaround_days: away.turnaroundDays,
    home_midweek_european: home.midweekEuropean,
    away_midweek_european: away.midweekEuropean,
    home_minutes_14d: home.minutes14d,
    away_minutes_14d: away.minutes14d,
  };
}
