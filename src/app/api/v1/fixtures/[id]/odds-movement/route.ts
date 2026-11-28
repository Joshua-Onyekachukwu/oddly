/**
 * GET /api/v1/fixtures/[id]/odds-movement
 *
 * Line-movement analytics for a fixture: per (market, selection) opening →
 * latest odds drift computed from `odds_snapshots`, plus a fixture-level
 * summary (average |drift|, shortening/drifting counts, steam signal, 1X2
 * line agreement) and human-readable labels for the UI.
 *
 * Auth: none — mirrors the sibling /fixtures/[id] route which uses the anon
 * key and relies on rate limiting only.
 *
 * Honest empty states:
 *   - unknown fixture            → 404 NOT_FOUND
 *   - fixture with no snapshots  → 200 with movements: [], summary: null
 */

import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  computeOddsMovement,
  summarizeFixtureMovement,
  movementLabel,
  type OddsSnapshotRow,
} from "@/lib/analytics/odds-movement";
import {
  successResponse,
  notFound,
  internalError,
  addRateLimitHeaders,
  checkRateLimit,
} from "@/lib/api/utils";

/** Snapshots per fixture are bounded by the 30-day retention in sync/odds.ts;
 *  20k rows is generous headroom for a busy fixture across 4 bookmakers. */
const SNAPSHOT_LIMIT = 20000;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const rl = checkRateLimit(`fixture-odds-movement:${id}`, request, 120, 60000);

  try {
    const supabase = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );

    // Fixture existence check — same pattern as the sibling fixture route.
    const { data: fixture, error: fixtureError } = await supabase
      .from("fixtures")
      .select("id")
      .eq("id", id)
      .maybeSingle();

    if (fixtureError) throw fixtureError;
    if (!fixture) {
      return notFound("Fixture");
    }

    // All snapshots for the fixture, oldest → newest. snapshot_time is the
    // real column (see match-context ODDS_COLS).
    const { data: rows, error: oddsError } = await supabase
      .from("odds_snapshots")
      .select("fixture_id, bookmaker, market, selection, odds, snapshot_time")
      .eq("fixture_id", id)
      .order("snapshot_time", { ascending: true })
      .limit(SNAPSHOT_LIMIT);

    if (oddsError) throw oddsError;

    const snapshotRows = (rows || []) as OddsSnapshotRow[];
    const movements = computeOddsMovement(snapshotRows);
    const summaries = summarizeFixtureMovement(movements);
    const summary = summaries[0] ?? null;

    const response = successResponse({
      fixture_id: id,
      snapshot_count: snapshotRows.length,
      movements,
      summary,
      labels: summary ? movementLabel(summary, movements) : [],
    });

    addRateLimitHeaders(response, rl.remaining, rl.resetAt);
    return response;
  } catch (error) {
    console.error(`GET /api/v1/fixtures/${id}/odds-movement error:`, error);
    return internalError();
  }
}
