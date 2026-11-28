/**
 * ODDLY Manager Context
 *
 * Pure helpers for the "manager change" match-context feature, populated by
 * scripts/ingest-managers.ts from API-Football /coachs?league&season.
 *
 * Caveats (documented, by design):
 *   - API-Football only exposes season-level coach identity, not appointment
 *     dates. "New manager" therefore means "coach name differs between the
 *     two most recent seasons we can see" — a mid-season change within a
 *     season is invisible, and a manager hired in season N-1 but still in
 *     post shows as "not new" in season N.
 *   - manager_tenure_games is estimated as the number of the team's fixtures
 *     since the season window start (see seasonWindowForLeague) — an upper
 *     bound on true tenure when the appointment was mid-season.
 */

/** Leagues whose season runs roughly Feb–Nov / calendar-year rather than Aug–May. */
const CALENDAR_YEAR_LEAGUES = new Set(["brasileirão", "mls", "npfl"]);

export interface SeasonWindow {
  /** Inclusive start date, YYYY-MM-DD. */
  start: string;
  /** Exclusive end date, YYYY-MM-DD. */
  endExclusive: string;
}

/**
 * Approximate fixture-date window for an API-Football "season" label.
 * European-style leagues: season S runs 1 Jul S → 30 Jun S+1.
 * Calendar-year leagues (Brazil, MLS, Nigeria): 1 Jan S → 1 Jan S+1.
 */
export function seasonWindowForLeague(
  season: number,
  leagueName?: string | null
): SeasonWindow {
  const cal = CALENDAR_YEAR_LEAGUES.has((leagueName || "").toLowerCase());
  if (cal) {
    return {
      start: `${season}-01-01`,
      endExclusive: `${season + 1}-01-01`,
    };
  }
  return {
    start: `${season}-07-01`,
    endExclusive: `${season + 1}-07-01`,
  };
}

/** Normalize a manager name for comparison (case/accents/whitespace). */
export function normalizeManagerName(name: string | null | undefined): string {
  return (name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when the current-season coach differs from the prior-season coach.
 * Returns false when either name is missing (unknown prior season → not
 * flagged; avoids false "new manager" positives for promoted/relocated teams).
 */
export function detectNewManager(
  currentName: string | null | undefined,
  previousName: string | null | undefined
): boolean {
  const cur = normalizeManagerName(currentName);
  const prev = normalizeManagerName(previousName);
  if (!cur || !prev) return false;
  return cur !== prev;
}

/**
 * Count fixtures on/after `sinceDate` (YYYY-MM-DD) in a list of kickoff
 * timestamps (ISO strings or dates). Used to estimate manager tenure games:
 * fixtures played since the (assumed) appointment at season start.
 */
export function gamesSinceDate(
  kickoffTimes: Array<string | Date | null | undefined>,
  sinceDate: string
): number {
  const since = new Date(`${sinceDate}T00:00:00Z`).getTime();
  if (!Number.isFinite(since)) return 0;
  let n = 0;
  for (const k of kickoffTimes) {
    if (!k) continue;
    const t = k instanceof Date ? k.getTime() : new Date(k).getTime();
    if (Number.isFinite(t) && t >= since) n++;
  }
  return n;
}
