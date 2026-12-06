/**
 * GET /api/v1/qualified-picks
 *
 * "Qualified predictions" — the validated high-confidence tiers from
 * docs/experiments/NINETY-PERCENT-RESEARCH.md, computed over upcoming
 * fixtures (default next 72h):
 *
 *   Q1 — DNB Home, calibrated prob ≥ 0.70  (backtest ~90.1% of decided
 *        bets; draws push/refund — see settledOutcome per pick. Live
 *        settled data has NOT yet confirmed the backtest rates — see
 *        TIER_INFO notes in qualified-picks.ts)
 *   Q2 — DC "12" (no draw), calibrated prob ≥ 0.80  (~88.1%)
 *   Q3 — DC "1X", calibrated prob ≥ 0.88  (~86.4%)
 *
 * Selection logic lives in src/lib/predictions/qualified-picks.ts
 * (pure). Candidates come from fetchRolloverCandidates — the same
 * fixtures → latest-predictions → best-odds pipeline as the rollover
 * engine and ticket-of-the-day.
 *
 * Auth: admin-only — mirrors GET /api/v1/predictions (prediction rows
 * are system data surfaced through the admin predictions API; the
 * dashboard card degrades silently for non-admin sessions).
 *
 * Query params:
 *   - hours: look-ahead window in hours (default 72, clamped 1–168)
 *
 * Response shape (successResponse wrapper → { success, data }):
 * {
 *   tiers: {
 *     Q1: QualifiedPick[],   // DNB home
 *     Q2: QualifiedPick[],   // DC 12
 *     Q3: QualifiedPick[],   // DC 1X
 *   },
 *   stats: {
 *     candidatesScanned, qualifiedPerTier: {Q1,Q2,Q3},
 *     marketAgreementRejected,
 *     window: { from, to },
 *   },
 *   generatedAt: string,
 * }
 *
 * QualifiedPick fields: fixtureId, fixtureLabel, kickoffTime, market,
 * selection, tier, rawProb, calibratedProb, odds, impliedProb,
 * agreementOk, flags ("no_market_price" when no odds existed),
 * dataQualityScore, settledOutcome (DNB push semantics), sourceId.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  requireAdmin,
  checkRateLimit,
  addRateLimitHeaders,
  internalError,
  successResponse,
  AuthError,
} from "@/lib/api/utils";
import { fetchRolloverCandidates } from "@/lib/rollover/candidates";
import { canonicalMarket } from "@/lib/rollover/engine";
import {
  selectQualifiedPicks,
  normalizeSelection,
  QualifiedPickInput,
} from "@/lib/predictions/qualified-picks";
import { primeCalibrationOverrides } from "@/lib/models/calibration";

const DEFAULT_WINDOW_HOURS = 72;
const MAX_WINDOW_HOURS = 168;

export async function GET(request: NextRequest) {
  try {
    // Same auth posture as GET /api/v1/predictions (admin-only).
    const { user } = await requireAdmin(request);

    const rl = checkRateLimit(`qualified-picks:${user.id}`, request, 30, 60_000);
    if (!rl.allowed) {
      return addRateLimitHeaders(
        NextResponse.json({ success: false, error: "Rate limit exceeded" }, { status: 429 }),
        rl.remaining,
        rl.resetAt
      );
    }

    const { searchParams } = new URL(request.url);
    const hoursParam = parseInt(searchParams.get("hours") || String(DEFAULT_WINDOW_HOURS), 10);
    const hours = Number.isFinite(hoursParam)
      ? Math.min(Math.max(hoursParam, 1), MAX_WINDOW_HOURS)
      : DEFAULT_WINDOW_HOURS;

    const windowFrom = new Date();
    const windowTo = new Date(Date.now() + hours * 60 * 60 * 1000);

    let bundle;
    try {
      bundle = await fetchRolloverCandidates(windowFrom, windowTo);
    } catch (fetchErr) {
      console.error("[QUALIFIED-PICKS] candidate fetch failed:", fetchErr);
      return internalError("Failed to load fixtures");
    }

    // Odds lookup: candidates already carry the BEST decimal odds per
    // (fixture, canonical market, normalized selection). Key them the
    // same way the tier selector normalizes so lookups line up.
    const oddsByKey = new Map<string, number>();
    for (const c of bundle.candidates) {
      const sel = normalizeSelection(c.market, c.selection);
      if (!sel) continue;
      const key = `${c.fixtureId}|${canonicalMarket(c.market)}|${sel}`;
      const prev = oddsByKey.get(key);
      if (prev == null || c.odds > prev) oddsByKey.set(key, c.odds);
    }

    // Feed every latest dnb/dc prediction into the selector — including
    // rows with NO odds (they qualify flagged `no_market_price`).
    const inputs: QualifiedPickInput[] = [];
    for (const p of bundle.latestPreds) {
      const market = canonicalMarket(p.market);
      if (market !== "dnb" && market !== "dc") continue;
      const sel = normalizeSelection(market, p.selection);
      if (!sel) continue;

      const fixture = bundle.fixtureById.get(p.fixture_id);
      const homeRel = Array.isArray(fixture?.home) ? fixture?.home[0] : fixture?.home;
      const awayRel = Array.isArray(fixture?.away) ? fixture?.away[0] : fixture?.away;
      const home = homeRel?.canonical_name ?? "Home";
      const away = awayRel?.canonical_name ?? "Away";

      inputs.push({
        fixtureId: p.fixture_id,
        fixtureLabel: `${home} vs ${away}`,
        kickoffTime: fixture?.kickoff_time ?? null,
        market: p.market,
        selection: p.selection,
        modelProbability: Number(p.model_probability),
        odds: oddsByKey.get(`${p.fixture_id}|${market}|${sel}`) ?? null,
        dataQualityScore:
          p.data_quality_score != null ? Number(p.data_quality_score) : null,
        result: p.result ?? null,
        sourceId: p.id,
      });
    }

    // Load DB-fitted calibration champions before the sync selector runs.
    await primeCalibrationOverrides();

    const { tiers, stats } = selectQualifiedPicks(inputs);

    const response = successResponse({
      tiers,
      stats: {
        ...stats,
        window: { from: windowFrom.toISOString(), to: windowTo.toISOString() },
      },
      generatedAt: new Date().toISOString(),
    });
    addRateLimitHeaders(response, rl.remaining, rl.resetAt);
    return response;
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json(
        { success: false, error: { code: error.code, message: error.message } },
        { status: error.status }
      );
    }
    console.error("[QUALIFIED-PICKS] qualified-picks failed:", error);
    return internalError("Qualified picks failed");
  }
}
