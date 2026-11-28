/**
 * ODDLY Squad Depth — pure functions, no DB access.
 *
 * Measures first-team quality vs bench quality per team from
 * player_importance scores plus recent-start counts, and sums the
 * importance of currently-unavailable players (injuries/suspensions).
 *
 * Ranking note: players are ranked by RECENT STARTS (desc), tie-broken by
 * importance — this approximates "who actually plays". Top-11 = first team,
 * ranks 12–18 = bench. When recentStarts data is unavailable the ranking
 * falls back to pure importance order (documented degradation).
 */

// ─── Types ────────────────────────────────────────────────────────────────

export interface SquadPlayerInput {
  /** Stable dedupe key (personKey of player name). */
  playerKey: string;
  displayName?: string | null;
  /** Importance on the 0..1 scale (player_importance.score_0_1). */
  importance01: number;
  /** Starts (is_starter appearances) in the lookback window; 0/undefined ok. */
  recentStarts?: number;
}

export interface SquadInjuryInput {
  playerKey: string;
  /** e.g. injured | suspended | doubtful | likely | out */
  status?: string | null;
  /** Importance 0..1; used when the player is absent from the squad list. */
  importance01?: number | null;
}

export interface SquadDepthResult {
  /** Sum of importance01 over the top-11 ranked players. */
  top11Importance: number;
  /** Sum of importance01 over players ranked 12–18. */
  benchImportance: number;
  /** bench / top11; null when top11 is 0 (no meaningful first team). */
  depthRatio: number | null;
  /** Sum of weighted importance01 of unavailable players. */
  injuryExposure: number;
  /** Number of distinct players with importance data. */
  squadSize: number;
}

// ─── Constants ────────────────────────────────────────────────────────────

export const TOP_TEAM_SIZE = 11;
export const BENCH_DEPTH = 7; // ranks 12–18

/** Unavailability weight by injury status (documented heuristic). */
export const INJURY_STATUS_WEIGHT: Record<string, number> = {
  injured: 1,
  out: 1,
  suspended: 1,
  doubtful: 0.5,
  likely: 0.5,
};
const DEFAULT_INJURY_WEIGHT = 0.5;

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}
function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

// ─── Core computation ─────────────────────────────────────────────────────

/**
 * Rank squad players: most recent starts first, then higher importance,
 * then key for determinism. Pure.
 */
export function rankSquadPlayers(players: SquadPlayerInput[]): SquadPlayerInput[] {
  return players
    .slice()
    .sort((a, b) => {
      const sa = a.recentStarts ?? 0;
      const sb = b.recentStarts ?? 0;
      if (sb !== sa) return sb - sa;
      if (b.importance01 !== a.importance01) return b.importance01 - a.importance01;
      return a.playerKey.localeCompare(b.playerKey);
    });
}

/**
 * Compute squad-depth metrics. `players` may contain duplicate playerKeys
 * (e.g. "K. Mbappe" / "Kylian Mbappé" rows in player_importance) — the
 * highest-importance row wins.
 */
export function computeSquadDepth(
  players: SquadPlayerInput[],
  injuries: SquadInjuryInput[] = []
): SquadDepthResult {
  // Dedupe by playerKey, keeping max importance (and max starts).
  const byKey = new Map<string, SquadPlayerInput>();
  for (const p of players) {
    if (!p.playerKey) continue;
    const imp = clamp01(Number(p.importance01) || 0);
    const starts = Math.max(0, Number(p.recentStarts) || 0);
    const existing = byKey.get(p.playerKey);
    if (!existing) {
      byKey.set(p.playerKey, { ...p, importance01: imp, recentStarts: starts });
    } else {
      existing.importance01 = Math.max(existing.importance01, imp);
      existing.recentStarts = Math.max(existing.recentStarts ?? 0, starts);
      if (!existing.displayName && p.displayName) existing.displayName = p.displayName;
    }
  }

  const ranked = rankSquadPlayers([...byKey.values()]);
  const top11 = ranked.slice(0, TOP_TEAM_SIZE);
  const bench = ranked.slice(TOP_TEAM_SIZE, TOP_TEAM_SIZE + BENCH_DEPTH);

  const top11Importance = top11.reduce((s, p) => s + p.importance01, 0);
  const benchImportance = bench.reduce((s, p) => s + p.importance01, 0);

  // Injury exposure: prefer the squad importance score; fall back to the
  // importance carried on the injury row itself.
  let injuryExposure = 0;
  for (const inj of injuries) {
    if (!inj.playerKey) continue;
    const status = (inj.status ?? "").toLowerCase();
    const weight = INJURY_STATUS_WEIGHT[status] ?? DEFAULT_INJURY_WEIGHT;
    const squadImp = byKey.get(inj.playerKey)?.importance01;
    const imp =
      squadImp != null
        ? squadImp
        : inj.importance01 != null
          ? clamp01(Number(inj.importance01))
          : 0;
    injuryExposure += weight * imp;
  }

  return {
    top11Importance: round3(top11Importance),
    benchImportance: round3(benchImportance),
    depthRatio: top11Importance > 0 ? round3(benchImportance / top11Importance) : null,
    injuryExposure: round3(injuryExposure),
    squadSize: ranked.length,
  };
}
