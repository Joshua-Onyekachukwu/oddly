/**
 * GET/POST /api/v1/cron/verify-fixtures
 *
 * Weekly verification of upcoming fixtures against ESPN scoreboards.
 * Flags fixtures whose home/away team pair does not appear on the ESPN
 * scoreboard for the fixture's league+date window — catches wrong team
 * assignments and bogus fixtures from The Odds API feed (e.g. Inter Miami
 * linked to Inter Milan, Man United to Man City, friendly mislabeled MLS).
 *
 * DETECTION + ALERT ONLY — never auto-fixes or deletes fixtures; manual
 * repair is the established precedent.
 *
 * Schedule: weekly Monday 05:00 UTC (vercel.json), after refit-calibration
 * at 04:00.
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { withLock } from "@/lib/cron/lock";
import { startRun, completeRun, type CronRunResult } from "@/lib/cron/logger";
import { verifyUpcomingFixtures } from "@/lib/sync/verify-fixtures";

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || "",
  process.env.SUPABASE_SERVICE_ROLE_KEY || ""
);

function isAuthorizedCron(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.VERCEL_CRON_SECRET;
  if (!cronSecret) {
    console.error("[VERIFY-FIXTURES] CRITICAL: VERCEL_CRON_SECRET not set");
    return false;
  }
  return authHeader === `Bearer ${cronSecret}`;
}

/** Log mismatches via the shared cron alert mechanism. Capped detail. */
async function alertOnMismatches(
  mismatches: Array<{
    fixtureId: string;
    league: string | null;
    kickoff: string | null;
    home: string | null;
    away: string | null;
    reason: string;
  }>
): Promise<void> {
  const top = mismatches.slice(0, 10).map((m) =>
    `${m.reason}: ${m.home} vs ${m.away} (${m.league || "?"}, ${m.kickoff?.slice(0, 16) || "?"})`
  );
  try {
    await supabaseAdmin.rpc("log_cron_alert", {
      p_job_name: "verify-fixtures",
      // NOTE: cron_alerts.alert_type has a CHECK constraint allowing only
      // FAILURE/STALE_LOCK/SLOW_RUN/HIGH_ERROR_RATE/DRAWDOWN/DRIFT — a
      // dedicated FIXTURE_MISMATCH type would need a migration. DRAWDOWN is
      // the closest "quality degraded vs expectation" bucket (same one the
      // learn cron uses for calibration-error alerts).
      p_alert_type: "DRAWDOWN",
      p_severity: "WARNING",
      p_message:
        `${mismatches.length} upcoming fixture(s) failed ESPN verification. ` +
        `Top ${top.length}: ${top.join(" | ")}`,
      p_metric_value: mismatches.length,
      p_threshold: 0,
    });
  } catch (err: any) {
    console.error("[VERIFY-FIXTURES] Failed to log alert:", err?.message);
  }
}

async function runVerify() {
  const report = await verifyUpcomingFixtures(supabaseAdmin);

  if (report.mismatches.length > 0) {
    console.warn(
      `[VERIFY-FIXTURES] ${report.mismatches.length} mismatch(es) of ${report.checked} checked`
    );
    for (const m of report.mismatches.slice(0, 20)) {
      console.warn(
        `[VERIFY-FIXTURES]   ${m.reason} fixture=${m.fixtureId} ` +
          `${m.home} vs ${m.away} (${m.league || "?"}, ${m.kickoff || "?"})`
      );
    }
    await alertOnMismatches(report.mismatches);
  }

  return report;
}

function cronResultFor(report: {
  checked: number;
  matched: number;
  mismatches: unknown[];
  espnRequests: number;
  errors: string[];
}): CronRunResult {
  return {
    status: report.mismatches.length > 0 ? "WARNING" : "SUCCESS",
    recordsProcessed: report.checked,
    errorCount: report.errors.length,
    metadata: {
      checked: report.checked,
      matched: report.matched,
      mismatches: report.mismatches.length,
      espnRequests: report.espnRequests,
      espnErrors: report.errors.slice(0, 10),
    },
  };
}

export async function GET(request: NextRequest) {
  try {
    if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const executionId = await startRun("verify-fixtures", "cron");
    const lockResult = await withLock("verify-fixtures", runVerify, {
      leaseSeconds: 600,
    });

    if (!lockResult.acquired) {
      await completeRun(executionId, { status: "SKIPPED", errorMessage: lockResult.error });
      return NextResponse.json({ success: true, skipped: true, reason: lockResult.error });
    }
    if (lockResult.error || !lockResult.result) {
      await completeRun(executionId, {
        status: "FAILED",
        errorMessage: lockResult.error || "no result",
        durationMs: lockResult.durationMs,
      });
      return NextResponse.json({ error: lockResult.error || "Verify failed" }, { status: 500 });
    }

    const report = lockResult.result;
    await completeRun(executionId, cronResultFor(report));

    return NextResponse.json({
      success: true,
      checked: report.checked,
      matched: report.matched,
      mismatches: report.mismatches.length,
      mismatchDetails: report.mismatches.slice(0, 20),
      espnRequests: report.espnRequests,
      errors: report.errors,
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[VERIFY-FIXTURES] Error:", error);
    return NextResponse.json({ error: "Fixture verification failed" }, { status: 500 });
  }
}

/** Admin-triggered run. */
export async function POST(request: NextRequest) {
  try {
    const { requireAdmin } = await import("@/lib/api/utils");
    await requireAdmin(request);

    const executionId = await startRun("verify-fixtures", "manual");
    const lockResult = await withLock("verify-fixtures", runVerify, {
      leaseSeconds: 600,
    });

    if (!lockResult.acquired) {
      await completeRun(executionId, { status: "SKIPPED", errorMessage: lockResult.error });
      return NextResponse.json({ success: true, skipped: true, reason: lockResult.error });
    }
    if (lockResult.error || !lockResult.result) {
      await completeRun(executionId, {
        status: "FAILED",
        errorMessage: lockResult.error || "no result",
        durationMs: lockResult.durationMs,
      });
      return NextResponse.json({ error: lockResult.error || "Verify failed" }, { status: 500 });
    }

    const report = lockResult.result;
    await completeRun(executionId, cronResultFor(report));

    return NextResponse.json({
      success: true,
      checked: report.checked,
      matched: report.matched,
      mismatches: report.mismatches.length,
      mismatchDetails: report.mismatches.slice(0, 20),
      espnRequests: report.espnRequests,
      errors: report.errors,
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[VERIFY-FIXTURES] Error:", error);
    return NextResponse.json({ error: "Fixture verification failed" }, { status: 500 });
  }
}
