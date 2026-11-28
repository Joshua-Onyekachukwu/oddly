/**
 * Odds line-movement analytics.
 *
 * Turns raw `odds_snapshots` rows (fixture_id, bookmaker, market, selection,
 * odds, snapshot_time) into per-selection movement metrics and a
 * fixture-level summary used for sharp-money / steam detection.
 *
 * Pure functions over plain arrays — no DB access — so everything is
 * unit-testable. The API route in
 * `src/app/api/v1/fixtures/[id]/odds-movement/route.ts` is the only caller
 * that touches Supabase.
 *
 * Multi-bookmaker policy (documented choice): rows are grouped by
 * (fixture_id, market, selection) across ALL bookmakers. Opening odds are the
 * earliest snapshot and latest odds the most recent snapshot regardless of
 * which book quoted them. Rationale: line movement is a property of the
 * market, not of one bookmaker — a single sharp book moving is exactly the
 * signal we want to catch, and aggregating per-book would hide it. The
 * distinct bookmaker count is still reported per movement.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Minimal row shape accepted by computeOddsMovement. */
export interface OddsSnapshotRow {
  fixture_id?: string | null;
  bookmaker?: string | null;
  market?: string | null;
  selection?: string | null;
  odds?: number | string | null;
  snapshot_time?: string | null;
  /** Legacy/alternate timestamp column — used when snapshot_time is absent. */
  captured_at?: string | null;
}

export type MovementDirection = "shortening" | "drifting" | "stable";

export interface OddsMovement {
  fixtureId: string;
  market: string;
  selection: string;
  /** Earliest snapshot odds across all bookmakers for this selection. */
  openingOdds: number;
  /** Most recent snapshot odds across all bookmakers. */
  latestOdds: number;
  /**
   * Fractional change in odds: (latest - opening) / opening.
   * Negative = odds shortened (implied probability rose).
   * Positive = odds drifted (implied probability fell).
   */
  driftPct: number;
  /** 1 / openingOdds — bookmaker-style implied probability (overround not removed). */
  impliedProbOpen: number | null;
  /** 1 / latestOdds. */
  impliedProbLatest: number | null;
  movementDirection: MovementDirection;
  /** Number of snapshot rows in this group (one per price change per book). */
  snapshotsCount: number;
  /** Distinct bookmakers that contributed snapshots to this group. */
  bookmakerCount: number;
  firstSeen: string | null;
  lastSeen: string | null;
}

export type LineAgreement =
  | "unanimous_shortening"
  | "unanimous_drifting"
  | "unanimous_stable"
  | "mixed"
  | "insufficient_data";

export interface FixtureMovementSummary {
  fixtureId: string;
  /** Number of (market, selection) movements computed. */
  movementsTracked: number;
  /** Number of distinct markets covered. */
  marketsTracked: number;
  /** Mean of |driftPct| across all movements (fraction, e.g. 0.031 = 3.1%). */
  avgAbsDriftPct: number | null;
  shortenedCount: number;
  driftedCount: number;
  stableCount: number;
  /**
   * Sharp-money indicator: true when ≥ STEAM_MIN_SELECTIONS selections in the
   * same fixture shortened by ≥ STEAM_MIN_DRIFT. Coordinated shortening across
   * unrelated selections is the classic steam/inside-money signature.
   */
  steamSignal: boolean;
  /**
   * Do the 1X2 (match_result: home/draw/away) selections all move the same
   * direction? 'insufficient_data' when fewer than all three are tracked.
   */
  lineAgreement: LineAgreement;
  /** The selection with the largest negative drift (most shortened), if any. */
  largestShortening: { market: string; selection: string; driftPct: number } | null;
  /** The selection with the largest positive drift (most drifted), if any. */
  largestDrifting: { market: string; selection: string; driftPct: number } | null;
}

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

/** |driftPct| at or below this is 'stable' (2%). */
export const MOVEMENT_STABLE_THRESHOLD = 0.02;
/** Shortening by at least this counts toward the steam signal (3%). */
export const STEAM_MIN_DRIFT = 0.03;
/** Minimum number of shortened selections for steamSignal. */
export const STEAM_MIN_SELECTIONS = 2;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function timeOf(r: OddsSnapshotRow): string {
  return r.snapshot_time || r.captured_at || "";
}

function toFiniteOdds(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "string" ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function directionOf(driftPct: number): MovementDirection {
  if (driftPct <= -MOVEMENT_STABLE_THRESHOLD) return "shortening";
  if (driftPct >= MOVEMENT_STABLE_THRESHOLD) return "drifting";
  return "stable";
}

// ---------------------------------------------------------------------------
// Per-selection movement
// ---------------------------------------------------------------------------

/**
 * Compute opening → latest odds movement per (fixture_id, market, selection).
 *
 * Rows with missing/invalid odds are ignored. Rows are sorted by
 * snapshot_time (falling back to captured_at, then input order for ties).
 * Bookmaker is NOT part of the grouping key — see the multi-bookmaker policy
 * note at the top of the file.
 */
export function computeOddsMovement(rows: OddsSnapshotRow[]): OddsMovement[] {
  const groups = new Map<string, { row: OddsSnapshotRow; idx: number; time: string }[]>();

  rows.forEach((r, idx) => {
    const fixtureId = r.fixture_id || "unknown";
    const market = (r.market || "unknown").toLowerCase();
    const selection = (r.selection || "").toLowerCase();
    if (!selection) return; // selection-less rows can't be joined to anything
    const key = `${fixtureId}::${market}::${selection}`;
    const list = groups.get(key) || [];
    list.push({ row: r, idx, time: timeOf(r) });
    groups.set(key, list);
  });

  const out: OddsMovement[] = [];

  for (const [key, entries] of groups) {
    // Stable sort by timestamp; missing timestamps sort first (empty string),
    // matching the convention in match-context.summarizeOdds.
    const sorted = [...entries].sort(
      (a, b) => a.time.localeCompare(b.time) || a.idx - b.idx
    );

    const valid = sorted
      .map((e) => ({ ...e, odds: toFiniteOdds(e.row.odds) }))
      .filter((e): e is typeof e & { odds: number } => e.odds !== null);

    if (valid.length === 0) continue;

    const first = valid[0];
    const last = valid[valid.length - 1];
    const openingOdds = first.odds;
    const latestOdds = last.odds;

    // driftPct is only meaningful when the opening price is positive.
    const driftPct =
      openingOdds > 0 ? round6((latestOdds - openingOdds) / openingOdds) : 0;

    const [fixtureId, market, selection] = key.split("::");
    const bookmakers = new Set(
      valid.map((e) => e.row.bookmaker).filter((b): b is string => Boolean(b))
    );

    out.push({
      fixtureId,
      market,
      selection,
      openingOdds,
      latestOdds,
      driftPct,
      impliedProbOpen: openingOdds > 0 ? round6(1 / openingOdds) : null,
      impliedProbLatest: latestOdds > 0 ? round6(1 / latestOdds) : null,
      movementDirection: directionOf(driftPct),
      snapshotsCount: valid.length,
      bookmakerCount: bookmakers.size,
      firstSeen: first.time || null,
      lastSeen: last.time || null,
    });
  }

  out.sort(
    (a, b) =>
      a.fixtureId.localeCompare(b.fixtureId) ||
      a.market.localeCompare(b.market) ||
      a.selection.localeCompare(b.selection)
  );
  return out;
}

// ---------------------------------------------------------------------------
// Fixture-level summary
// ---------------------------------------------------------------------------

const H2H_SELECTIONS = ["home", "draw", "away"] as const;

/**
 * Aggregate per-selection movements into fixture-level summaries.
 * Groups by fixtureId, so movements spanning multiple fixtures produce one
 * summary per fixture (sorted by fixtureId).
 */
export function summarizeFixtureMovement(
  movements: OddsMovement[]
): FixtureMovementSummary[] {
  const byFixture = new Map<string, OddsMovement[]>();
  for (const m of movements) {
    const list = byFixture.get(m.fixtureId) || [];
    list.push(m);
    byFixture.set(m.fixtureId, list);
  }

  const out: FixtureMovementSummary[] = [];

  for (const [fixtureId, list] of byFixture) {
    const markets = new Set(list.map((m) => m.market));
    const avgAbsDriftPct =
      list.length > 0
        ? round6(list.reduce((s, m) => s + Math.abs(m.driftPct), 0) / list.length)
        : null;

    const shortened = list.filter((m) => m.movementDirection === "shortening");
    const drifted = list.filter((m) => m.movementDirection === "drifting");
    const stable = list.filter((m) => m.movementDirection === "stable");

    const steamCount = list.filter(
      (m) => m.movementDirection === "shortening" && m.driftPct <= -STEAM_MIN_DRIFT
    ).length;
    const steamSignal = steamCount >= STEAM_MIN_SELECTIONS;

    // 1X2 line agreement: only meaningful when home/draw/away are all tracked.
    let lineAgreement: LineAgreement = "insufficient_data";
    if (list.some((m) => m.market === "match_result")) {
      const h2h = list.filter(
        (m) => m.market === "match_result" && H2H_SELECTIONS.includes(m.selection as never)
      );
      const present = new Set(h2h.map((m) => m.selection));
      const complete = H2H_SELECTIONS.every((s) => present.has(s));
      if (complete) {
        const dirs = new Set(h2h.map((m) => m.movementDirection));
        if (dirs.size === 1) {
          const d = h2h[0].movementDirection;
          lineAgreement =
            d === "shortening"
              ? "unanimous_shortening"
              : d === "drifting"
                ? "unanimous_drifting"
                : "unanimous_stable";
        } else {
          lineAgreement = "mixed";
        }
      }
    }

    const byDrift = [...list].sort((a, b) => a.driftPct - b.driftPct);
    const mostShortened = byDrift[0];
    const mostDrifted = byDrift[byDrift.length - 1];

    out.push({
      fixtureId,
      movementsTracked: list.length,
      marketsTracked: markets.size,
      avgAbsDriftPct,
      shortenedCount: shortened.length,
      driftedCount: drifted.length,
      stableCount: stable.length,
      steamSignal,
      lineAgreement,
      largestShortening:
        mostShortened && mostShortened.driftPct < 0
          ? {
              market: mostShortened.market,
              selection: mostShortened.selection,
              driftPct: mostShortened.driftPct,
            }
          : null,
      largestDrifting:
        mostDrifted && mostDrifted.driftPct > 0
          ? {
              market: mostDrifted.market,
              selection: mostDrifted.selection,
              driftPct: mostDrifted.driftPct,
            }
          : null,
    });
  }

  out.sort((a, b) => a.fixtureId.localeCompare(b.fixtureId));
  return out;
}

// ---------------------------------------------------------------------------
// Human-readable labels
// ---------------------------------------------------------------------------

/** Human label for a market key, e.g. 'over_under_2.5' → 'O/U 2.5'. */
export function marketLabel(market: string): string {
  if (market === "match_result") return "1X2";
  const ou = market.match(/^over_under_([\d.]+)$/);
  if (ou) return `O/U ${ou[1]}`;
  const known: Record<string, string> = {
    btts: "BTTS",
    double_chance: "Double Chance",
    draw_no_bet: "Draw No Bet",
  };
  return known[market] || market;
}

/** Human label for a selection within a market, e.g. ('over_under_2.5','over') → 'Over 2.5'. */
export function selectionLabel(market: string, selection: string): string {
  const ou = market.match(/^over_under_([\d.]+)$/);
  switch (selection) {
    case "home":
      return "Home";
    case "away":
      return "Away";
    case "draw":
      return "Draw";
    case "over":
      return ou ? `Over ${ou[1]}` : "Over";
    case "under":
      return ou ? `Under ${ou[1]}` : "Under";
    case "yes":
      return "Yes";
    case "no":
      return "No";
    case "1x":
      return "Home or Draw";
    case "x2":
      return "Draw or Away";
    case "12":
      return "Home or Away";
    default:
      return selection;
  }
}

/**
 * Turn a fixture summary (+ optional movements for detail) into short
 * human-readable strings for the UI.
 *
 * Examples:
 *   "Odds shortening — sharp money on Home"
 *   "Line drifting — market cooling on Over 2.5"
 *   "Steam signal — 3 selections shortening ≥3%"
 *
 * Returns [] when there is no tracked movement; callers may substitute their
 * own empty-state copy.
 */
export function movementLabel(
  summary: FixtureMovementSummary,
  movements?: OddsMovement[]
): string[] {
  const labels: string[] = [];
  const list = movements ?? [];

  // Steam signal first — highest-signal item.
  if (summary.steamSignal) {
    const count = list.filter(
      (m) => m.movementDirection === "shortening" && m.driftPct <= -STEAM_MIN_DRIFT
    ).length;
    labels.push(
      `Steam signal — ${count} selections shortening ≥${(STEAM_MIN_DRIFT * 100).toFixed(0)}%`
    );
  }

  // Largest individual movers.
  if (summary.largestShortening) {
    const m = summary.largestShortening;
    const pct = Math.abs(m.driftPct * 100).toFixed(1);
    labels.push(
      `Odds shortening — sharp money on ${selectionLabel(m.market, m.selection)} (${marketLabel(m.market)}, −${pct}%)`
    );
  }
  if (summary.largestDrifting) {
    const m = summary.largestDrifting;
    const pct = (m.driftPct * 100).toFixed(1);
    labels.push(
      `Line drifting — market cooling on ${selectionLabel(m.market, m.selection)} (${marketLabel(m.market)}, +${pct}%)`
    );
  }

  // 1X2 unanimity is notable on its own.
  if (summary.lineAgreement === "unanimous_shortening") {
    labels.push("Entire 1X2 line shortening — broad market agreement");
  } else if (summary.lineAgreement === "unanimous_drifting") {
    labels.push("Entire 1X2 line drifting — broad market cooling");
  }

  return labels;
}
