/**
 * GET /api/v1/qualified-picks
 *
 * "Qualified predictions" — high-confidence tiers computed over
 * upcoming fixtures (default next 72h). Tier gates live in
 * src/lib/predictions/qualified-picks.ts (TIER_THRESHOLD /
 * TIER_SUSPENDED / TIER_INFO are the source of truth):
 *
 *   Q1 — DNB Home, calibrated prob ≥ 0.70  (SUSPENDED — live settled
 *        data diverged from the ~90% backtest claim; see TIER_SUSPENDED)
 *   Q2 — DC "12" (no draw), calibrated prob ≥ 0.80  (~88.1% backtest)
 *   Q3 — DC "1X", calibrated prob ≥ 0.88  (~86.4% backtest)
 *   Q4 — OU Over 0.5, calibrated prob ≥ 0.75  (~94.5% live, n=128)
 *   Q5 — OU Under 4.5, calibrated prob ≥ 0.70  (~80.0% live, n=85)
 *   Q6 — OU Over 1.5, calibrated prob ≥ 0.70  (~84.0% live, n=50)
 *   Q7 — HomeGoals Over 0.5, calibrated prob ≥ 0.80  (~82.5% live, n=40)
 *   Q8 — AwayGoals Over 0.5, calibrated prob ≥ 0.55  (~81.9% live, n=72)
 *   Q9 — AwayWinToNil "no", calibrated prob ≥ 0.85  (~89.3% live, n=56)
 *   Q10 — AwayCleanSheet "no", calibrated prob ≥ 0.85  (~85.7% live, n=42)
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
 *     Q1: QualifiedPick[],   // DNB home (suspended — always empty)
 *     Q2: QualifiedPick[],   // DC 12
 *     Q3: QualifiedPick[],   // DC 1X
 *     Q4..Q10: QualifiedPick[], // live-validated extreme totals/scoreline tiers
 *   },
 *   stats: {
 *     candidatesScanned, qualifiedPerTier: {Q1..Q10},
 *     marketAgreementRejected,
 *     window: { from, to },
 *   },
 *   tierInfo: TIER_INFO,    // labels/rules/honesty notes per tier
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
  TIER_MARKETS,
  TIER_INFO,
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

    // Feed every latest tier-market prediction into the selector —
    // including rows with NO odds (they qualify flagged
    // `no_market_price`).
    const inputs: QualifiedPickInput[] = [];
    for (const p of bundle.latestPreds) {
      const market = canonicalMarket(p.market);
      if (!TIER_MARKETS.has(market)) continue;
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
      tierInfo: TIER_INFO,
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
