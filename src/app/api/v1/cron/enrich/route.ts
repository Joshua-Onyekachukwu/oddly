import { NextRequest, NextResponse } from "next/server";
import { runApiFootballEnrichment } from "@/lib/enrichment/api-football";
import { withLock } from "@/lib/cron/lock";
import { startRun, completeRun } from "@/lib/cron/logger";

/**
 * Verify the request is from Vercel Cron or an authorized caller.
 * Vercel Cron sends: Authorization: Bearer <VERCEL_CRON_SECRET>
 */
function isAuthorizedCron(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.VERCEL_CRON_SECRET;

  // If no cron secret configured, deny (fail closed)
  if (!cronSecret) {
    console.error("[CRON] CRITICAL: VERCEL_CRON_SECRET not set — cron auth disabled");
    return false;
  }

  return authHeader === `Bearer ${cronSecret}`;
}

/**
 * GET /api/v1/cron/enrich
 *
 * Hourly Vercel Cron. Runs one API-Football enrichment pass:
 * confirmed lineups for fixtures inside the ~100min pre-kickoff window,
 * then per-league injury lists — all under a hard daily request budget
 * tracked in api_usage_daily (free plan: 100 req/day).
 */
export async function GET(request: NextRequest) {
  try {
    if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    console.log("[CRON] Starting API-Football enrichment...");
    const executionId = await startRun("enrich", "cron");
    const lockResult = await withLock("enrich", () => runApiFootballEnrichment(), {
      leaseSeconds: 300,
    });

    if (!lockResult.acquired) {
      await completeRun(executionId, {
        status: "SKIPPED",
        errorMessage: lockResult.error,
      });
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: lockResult.error,
      });
    }

    const result = lockResult.result;
    if (lockResult.error || !result) {
      await completeRun(executionId, {
        status: "FAILED",
        errorMessage: lockResult.error || "No result",
        durationMs: lockResult.durationMs,
      });
      return NextResponse.json(
        { error: lockResult.error || "Enrichment failed" },
        { status: 500 }
      );
    }

    await completeRun(executionId, {
      status: result.success ? "SUCCESS" : "WARNING",
      recordsProcessed: result.fixturesSeen,
      recordsCreated: result.lineupsStored + result.injuriesUpserted,
      apiCalls: result.requestsUsedToday,
      errorCount: result.errors.length,
      errorMessage:
        result.errors.slice(0, 5).join("; ") || result.skippedReason || undefined,
      durationMs: lockResult.durationMs,
      metadata: {
        lineups_fetched: result.lineupsFetched,
        lineups_stored: result.lineupsStored,
        injuries_fetched: result.injuriesFetched,
        injuries_upserted: result.injuriesUpserted,
        injuries_skipped: result.injuriesSkipped,
        budget_remaining: result.budgetRemaining,
        skipped_reason: result.skippedReason,
      },
    });

    console.log(
      `[CRON] Enrich completed in ${lockResult.durationMs}ms — ` +
        `${result.lineupsStored} lineups, ${result.injuriesUpserted} injuries, ` +
        `${result.requestsUsedToday} req used today`
    );
    return NextResponse.json(result);
  } catch (error) {
    console.error("Enrich cron error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/v1/cron/enrich
 *
 * Manual trigger (admin JWT required).
 * Body: {} — no parameters; the run is always a full pass.
 */
export async function POST(request: NextRequest) {
  try {
    const { requireAdmin } = await import("@/lib/api/utils");
    await requireAdmin(request);

    console.log("[MANUAL] Enrichment triggered");
    const executionId = await startRun("enrich", "manual");
    const lockResult = await withLock("enrich", () => runApiFootballEnrichment(), {
      leaseSeconds: 300,
    });

    if (!lockResult.acquired) {
      await completeRun(executionId, {
        status: "SKIPPED",
        errorMessage: lockResult.error,
      });
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: lockResult.error,
      });
    }

    const result = lockResult.result;
    if (lockResult.error || !result) {
      await completeRun(executionId, {
        status: "FAILED",
        errorMessage: lockResult.error || "No result",
        durationMs: lockResult.durationMs,
      });
      return NextResponse.json(
        { error: lockResult.error || "Enrichment failed" },
        { status: 500 }
      );
    }

    await completeRun(executionId, {
      status: result.success ? "SUCCESS" : "WARNING",
      recordsProcessed: result.fixturesSeen,
      recordsCreated: result.lineupsStored + result.injuriesUpserted,
      apiCalls: result.requestsUsedToday,
      errorCount: result.errors.length,
      durationMs: lockResult.durationMs,
      metadata: { manual: true, budget_remaining: result.budgetRemaining },
    });

    return NextResponse.json(result);
  } catch (error) {
    console.error("Enrich manual trigger error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
