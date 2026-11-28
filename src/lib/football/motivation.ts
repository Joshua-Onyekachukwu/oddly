/**
 * ODDLY Match-Motivation context — pure functions, no DB access.
 *
 * Derives per-team motivation signals (title race / relegation battle /
 * European places / mid-table / nothing-to-play-for) from a standings table
 * produced by ./standings.ts, plus season-progress helpers used by
 * scripts/materialize-motivation.ts.
 *
 * IMPORTANT data caveat (documented for consumers): the fixtures table may
 * not yet contain finished results for the *current* season. The materialize
 * script therefore computes standings from the most recent season cluster
 * that has finished fixtures ("reference table") while evaluating season
 * progress against the season window containing `now`. Gaps/positions are
 * carried over from the reference table — treat them as "latest known
 * table", not a live 2026-27 table.
 */

import { computeStandings, StandingMatchInput, StandingRow } from "./standings";

// ─── Types ────────────────────────────────────────────────────────────────

export type MotivationClass =
  | "title_race"
  | "relegation_battle"
  | "european_spots"
  | "mid_table"
  | "nothing_to_play_for";

export interface SeasonWindow {
  /** Index of the cluster (0-based, chronological). */
  index: number;
  /** ISO timestamp of first fixture kickoff in the cluster. */
  start: string;
  /** ISO timestamp of last fixture kickoff in the cluster. */
  end: string;
  /** Number of fixtures (any status) in the cluster. */
  fixtureCount: number;
}

export interface MotivationAssessment {
  position: number;
  points: number;
  gamesPlayed: number;
  teamCount: number;
  /** Points behind the league leader (0 for the leader). */
  gapToLeader: number;
  /**
   * Points relative to the relegation safety line: >= 0 means the team is
   * at/above the last safe position; < 0 means inside (or below) the zone.
   */
  gapToRelegation: number;
  /** Points relative to the last European qualification spot (can be negative). */
  gapToEurope: number;
  pointsPerGame: number;
  /**
   * Points per game required over the remaining season games to stay above
   * the relegation line. Null when no games remain or already safe with
   * margin (negative value is returned as-is when the team is below the
   * line — caller decides how to display).
   */
  requiredPaceToSafety: number | null;
  /** 0..1 fraction of the current season elapsed. */
  seasonProgress: number;
  motivationClass: MotivationClass;
  /** 0..1 motivation score. */
  motivationScore: number;
  /** Team is within ~6 pts of a decisive boundary late in the season. */
  mustWin: boolean;
  /** Human-readable reasons the class was assigned (debugging/tests). */
  reasons: string[];
}

// ─── Constants ────────────────────────────────────────────────────────────

/** Default points-per-game expectation used when computing season length. */
export const SEASON_GAMES_PER_TEAM_FACTOR = 2; // double round-robin

/** Assumed length of a football season in days (Aug→May ≈ 300). */
export const DEFAULT_SEASON_DAYS = 300;

/** Gap > this many days between consecutive fixtures splits seasons. */
export const DEFAULT_SEASON_GAP_DAYS = 60;

/** Base motivation scores per class (0..1). */
export const MOTIVATION_BASE_SCORE: Record<MotivationClass, number> = {
  title_race: 0.9,
  relegation_battle: 0.85,
  european_spots: 0.6,
  mid_table: 0.35,
  nothing_to_play_for: 0.1,
};

/** Explicit relegation-zone sizes for common league sizes. */
const RELEGATION_ZONE_BY_SIZE: Record<number, number> = {
  20: 3,
  18: 4,
  16: 2,
};

// ─── Season window helpers ────────────────────────────────────────────────

function parseTime(iso: string): number {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
}

/**
 * Cluster sorted kickoff timestamps into season windows. A gap larger than
 * `gapDays` between consecutive kickoffs starts a new season. Input does not
 * need to be sorted — it is sorted internally. Pure & testable.
 */
export function deriveSeasonWindows(
  kickoffs: Array<string | null | undefined>,
  gapDays: number = DEFAULT_SEASON_GAP_DAYS
): SeasonWindow[] {
  const times = kickoffs
    .map((k) => parseTime(k ?? ""))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (times.length === 0) return [];

  const gapMs = gapDays * 86_400_000;
  const windows: SeasonWindow[] = [];
  let curStart = times[0];
  let curEnd = times[0];
  let curCount = 1;

  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] > gapMs) {
      windows.push({
        index: windows.length,
        start: new Date(curStart).toISOString(),
        end: new Date(curEnd).toISOString(),
        fixtureCount: curCount,
      });
      curStart = times[i];
      curCount = 0;
    }
    curEnd = times[i];
    curCount += 1;
  }
  windows.push({
    index: windows.length,
    start: new Date(curStart).toISOString(),
    end: new Date(curEnd).toISOString(),
    fixtureCount: curCount,
  });
  return windows;
}

/** Most recent Aug 1 (UTC) on or before the given ISO timestamp. */
export function aug1OnOrBefore(iso: string): string {
  const d = new Date(parseTime(iso));
  if (!Number.isFinite(d.getTime())) return iso;
  let y = d.getUTCFullYear();
  if (d.getUTCMonth() < 7) y -= 1; // Jan–Jul belongs to season started prev Aug
  return `${y}-08-01T00:00:00.000Z`;
}

/**
 * Season label "YYYY-YY" (e.g. "2025-26") for a season starting near
 * `seasonStartISO`. The label year is the August that begins the season
 * containing `seasonStart + seasonDays` — robust to leagues whose season
 * opens in July or whose fixture coverage starts mid-season.
 */
export function seasonLabelForStart(
  seasonStartISO: string,
  seasonDays: number = DEFAULT_SEASON_DAYS
): string {
  const start = parseTime(seasonStartISO);
  if (!Number.isFinite(start)) return "unknown";
  const end = start + seasonDays * 86_400_000;
  const aug = aug1OnOrBefore(new Date(end).toISOString());
  const y = parseInt(aug.slice(0, 4), 10);
  return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}

/**
 * Fraction (0..1) of the season elapsed at `nowISO`, assuming the season
 * started at `seasonStartISO` and lasts `seasonDays`. Clamped; a season
 * whose window is entirely in the past returns 1.
 */
export function seasonProgress(
  nowISO: string,
  seasonStartISO: string,
  seasonDays: number = DEFAULT_SEASON_DAYS
): number {
  const now = parseTime(nowISO);
  const start = parseTime(seasonStartISO);
  if (!Number.isFinite(now) || !Number.isFinite(start) || seasonDays <= 0) return 0;
  const p = (now - start) / (seasonDays * 86_400_000);
  return Math.min(1, Math.max(0, p));
}

// ─── Relegation / European zone helpers ───────────────────────────────────

/**
 * Number of relegated positions for a league of `teamCount` teams.
 * Explicit for 20/18/16-team leagues; falls back to ~15% rounded, min 2.
 */
export function defaultRelegationZoneSize(teamCount: number): number {
  if (RELEGATION_ZONE_BY_SIZE[teamCount]) return RELEGATION_ZONE_BY_SIZE[teamCount];
  return Math.max(2, Math.round(teamCount * 0.15));
}

// ─── Core classification ──────────────────────────────────────────────────

export interface MotivationContext {
  /** Points of the league leader (max points). */
  leaderPoints: number;
  /**
   * Points of the team sitting at the last SAFE position
   * (position = teamCount - relegationZoneSize). gapToRelegation is
   * measured against this.
   */
  relegationLinePoints: number;
  /** Points of the team at the last European qualification spot. */
  europeanLinePoints: number;
  relegationZoneSize?: number;
  europeanSpots?: number;
  /** Season progress 0..1 (default 0.5 = mid-season). */
  seasonProgress?: number;
  /** Expected total season games per team (default 2*(teamCount-1)). */
  expectedSeasonGames?: number;
}

const LATE_PROGRESS = 0.7;
const MUST_WIN_PROGRESS = 0.6;
const MUST_WIN_GAP = 6;

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}
function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/**
 * Classify one team's motivation from its standing + league context.
 * Pure function — all league-level numbers must be supplied by the caller
 * (see computeLeagueMotivation for the standings-table convenience wrapper).
 */
export function classifyMotivation(
  team: { position: number; points: number; gamesPlayed: number },
  teamCount: number,
  ctx: MotivationContext
): MotivationAssessment {
  const zoneSize = ctx.relegationZoneSize ?? defaultRelegationZoneSize(teamCount);
  const euroSpots = ctx.europeanSpots ?? 5;
  const progress = clamp01(ctx.seasonProgress ?? 0.5);
  const late = progress >= LATE_PROGRESS;

  const gapToLeader = Math.max(0, ctx.leaderPoints - team.points);
  const gapToRelegation = team.points - ctx.relegationLinePoints;
  const gapToEurope = team.points - ctx.europeanLinePoints;

  const gamesRemaining = Math.max(
    0,
    (ctx.expectedSeasonGames ?? SEASON_GAMES_PER_TEAM_FACTOR * (teamCount - 1)) - team.gamesPlayed
  );
  const pointsPerGame = team.gamesPlayed > 0 ? team.points / team.gamesPlayed : 0;
  const neededToSafety = ctx.relegationLinePoints + 1 - team.points;
  const requiredPaceToSafety =
    gamesRemaining > 0 ? round3(neededToSafety / gamesRemaining) : null;

  // Thresholds loosen early in the season (small samples, carried-over
  // tables) and tighten late.
  const titleGapLimit = late ? 7 : 12;
  const relegGapLimit = late ? 5 : 9;
  const euroGapLimit = late ? 4 : 8;
  const euroPosBuffer = late ? 1 : 2;

  const reasons: string[] = [];
  let motivationClass: MotivationClass;

  const inTitleRace =
    gapToLeader <= titleGapLimit && team.position <= Math.max(3, Math.ceil(teamCount * 0.25));
  const inRelegationZone = team.position > teamCount - zoneSize;
  const nearRelegation = gapToRelegation <= relegGapLimit;
  const inEurope = team.position <= euroSpots;
  const chasingEurope =
    !inEurope &&
    team.position <= euroSpots + euroPosBuffer &&
    gapToEurope <= euroGapLimit;

  // Safely nothing to play for: late season, clear of relegation, clear of
  // Europe and the title.
  const safeAndSettled =
    late &&
    gapToRelegation > 10 &&
    team.position > euroSpots + 2 &&
    gapToLeader > 15;

  if (inTitleRace) {
    motivationClass = "title_race";
    reasons.push(`gap to leader ${gapToLeader} <= ${titleGapLimit}`);
  } else if (inRelegationZone || nearRelegation) {
    motivationClass = "relegation_battle";
    reasons.push(
      inRelegationZone
        ? `position ${team.position} inside bottom-${zoneSize} zone`
        : `gap to safety ${gapToRelegation} <= ${relegGapLimit}`
    );
  } else if (inEurope || chasingEurope) {
    motivationClass = "european_spots";
    reasons.push(
      inEurope
        ? `position ${team.position} inside top-${euroSpots}`
        : `within ${euroPosBuffer} places / ${euroGapLimit} pts of Europe`
    );
  } else if (safeAndSettled) {
    motivationClass = "nothing_to_play_for";
    reasons.push("late season with safe margins to all boundaries");
  } else {
    motivationClass = "mid_table";
    reasons.push("no decisive boundary within reach");
  }

  // Score: contested classes scale with closeness to the boundary;
  // settled classes use the flat base.
  let score = MOTIVATION_BASE_SCORE[motivationClass];
  if (motivationClass === "title_race") {
    const closeness = 1 - clamp01(gapToLeader / titleGapLimit);
    score = score * (0.65 + 0.35 * closeness);
  } else if (motivationClass === "relegation_battle") {
    // Negative gap (inside zone) counts as maximal closeness.
    const closeness = 1 - clamp01(Math.max(0, gapToRelegation) / relegGapLimit);
    score = score * (0.65 + 0.35 * closeness);
  } else if (motivationClass === "european_spots" && chasingEurope) {
    const closeness = 1 - clamp01(Math.max(0, gapToEurope) / euroGapLimit);
    score = score * (0.65 + 0.35 * closeness);
  }

  const mustWin =
    progress >= MUST_WIN_PROGRESS &&
    (motivationClass === "relegation_battle" ||
      gapToRelegation <= MUST_WIN_GAP ||
      (motivationClass === "title_race" && gapToLeader <= MUST_WIN_GAP));

  return {
    position: team.position,
    points: team.points,
    gamesPlayed: team.gamesPlayed,
    teamCount,
    gapToLeader,
    gapToRelegation,
    gapToEurope,
    pointsPerGame: round3(pointsPerGame),
    requiredPaceToSafety,
    seasonProgress: round3(progress),
    motivationClass,
    motivationScore: round3(clamp01(score)),
    mustWin,
    reasons,
  };
}

/**
 * Convenience wrapper: compute motivation for every row of a standings
 * table (from computeStandings). `position` is the 1-based rank after the
 * standings sort. Rows without a teamId cannot be persisted — they are
 * still assessed but flagged via `teamId: null` in the result.
 */
export function computeLeagueMotivation(
  standingsRows: StandingRow[],
  // leaderPoints / relegationLinePoints / europeanLinePoints are derived
  // from the table itself — callers only supply progress + zone sizes.
  ctx: Partial<MotivationContext> & { seasonProgress: number }
): Array<MotivationAssessment & { teamId: string | null; teamName: string }> {
  const teamCount = standingsRows.length;
  if (teamCount < 2) return [];

  const leaderPoints = standingsRows[0]?.points ?? 0;
  const zoneSize = ctx.relegationZoneSize ?? defaultRelegationZoneSize(teamCount);
  const euroSpots = ctx.europeanSpots ?? 5;
  // Points of the last safe team (position teamCount - zoneSize, 1-based).
  const safeIdx = Math.max(0, teamCount - zoneSize - 1);
  const relegationLinePoints = standingsRows[safeIdx]?.points ?? 0;
  const europeanLinePoints = standingsRows[Math.max(0, euroSpots - 1)]?.points ?? 0;

  const fullCtx: MotivationContext = {
    ...ctx,
    leaderPoints,
    relegationLinePoints,
    europeanLinePoints,
    relegationZoneSize: zoneSize,
    europeanSpots: euroSpots,
  };

  return standingsRows.map((row, i) => ({
    ...classifyMotivation(
      { position: i + 1, points: row.points, gamesPlayed: row.played },
      teamCount,
    fullCtx),
    teamId: row.teamId,
    teamName: row.teamName,
  }));
}

// ─── Season/fixture plumbing used by the materialize script ───────────────

export interface FixtureLite {
  id: string;
  league_id: string | null;
  kickoff_time: string | null;
  status: string | null;
  home_team_id: string | null;
  away_team_id: string | null;
  home_score: number | null;
  away_score: number | null;
}

/** Convert raw fixture rows into StandingMatchInput for computeStandings. */
export function fixturesToStandingInput(fixtures: FixtureLite[]): StandingMatchInput[] {
  return fixtures
    .slice()
    .sort((a, b) => parseTime(a.kickoff_time ?? "") - parseTime(b.kickoff_time ?? ""))
    .map((f) => ({
      homeTeamId: f.home_team_id,
      awayTeamId: f.away_team_id,
      homeScore: f.home_score,
      awayScore: f.away_score,
      status: f.status,
    }));
}
