/**
 * GET/POST /api/v1/cron/refit-calibration
 *
 * Weekly refit of per-market calibration maps from settled production
 * predictions. Fits raw-probability → win-rate curves per calibration
 * key (1x2, dc|1x, dc|x2, dc|12, dnb|home, dnb|away, btts|yes/no,
 * ou|over/under), shrunk toward the incumbent map, and promotes a new
 * champion into `calibration_map_versions` only when its log-loss on
 * the settled set strictly beats the incumbent.

 * The runtime calibration layer (src/lib/models/calibration.ts) picks
 * up champions via primeCalibrationOverrides() — called by the
 * qualified-picks and ticket-of-the-day routes.
 *
 * Schedule: weekly Monday 04:00 UTC (vercel.json), after the Sunday
 * learn cron has refreshed settlement-derived metrics.
 */

import { NextRequest, NextResponse } from "next/server";
import { withLock } from "@/lib/cron/lock";
import { startRun, completeRun, type CronRunResult } from "@/lib/cron/logger";
import { adminClient, runCalibrationRefit } from "@/lib/models/calibration-refit";

function isAuthorizedCron(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.VERCEL_CRON_SECRET;
  if (!cronSecret) {
    console.error("[REFIT-CAL] CRITICAL: VERCEL_CRON_SECRET not set");
    return false;
  }
  return authHeader === `Bearer ${cronSecret}`;
}

async function runRefit(dryRun: boolean) {
  const supabase = adminClient();
  const report = await runCalibrationRefit(supabase, { dryRun });

  const cronResult: CronRunResult = {
    status: "SUCCESS",
    recordsProcessed: report.settledRowsScanned,
    metadata: {
      keysEvaluated: report.keysEvaluated,
      keysPromoted: report.keysPromoted,
      keysRejected: report.keysRejected,
      keysSkipped: report.keysSkipped,
      dryRun,
      divergenceCount: report.divergences.length,
      alertsFired: report.alertsFired,
      divergences: report.divergences.map((d) => ({
        mapKey: d.mapKey,
        sampleSize: d.sampleSize,
        expectedAccuracy: +d.expectedAccuracy.toFixed(4),
        actualAccuracy: +d.actualAccuracy.toFixed(4),
        divergence: +d.divergence.toFixed(4),
      })),
      promotedKeys: report.results
        .filter((r) => r.promoted)
        .map((r) => r.mapKey),
    },
  };
  return { report, cronResult };
}

export async function GET(request: NextRequest) {
  try {
    if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const executionId = await startRun("refit-calibration", "cron");
    const lockResult = await withLock("refit-calibration", () => runRefit(false), {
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
      return NextResponse.json({ error: lockResult.error || "Refit failed" }, { status: 500 });
    }

    const { report, cronResult } = lockResult.result;
    await completeRun(executionId, cronResult);

    return NextResponse.json({
      success: true,
      dryRun: false,
      windowDays: report.windowDays,
      settledRowsScanned: report.settledRowsScanned,
      keysEvaluated: report.keysEvaluated,
      keysPromoted: report.keysPromoted,
      keysRejected: report.keysRejected,
      keysSkipped: report.keysSkipped,
      divergences: report.divergences.map((d) => ({
        mapKey: d.mapKey,
        sampleSize: d.sampleSize,
        expectedAccuracy: +d.expectedAccuracy.toFixed(4),
        actualAccuracy: +d.actualAccuracy.toFixed(4),
        divergence: +d.divergence.toFixed(4),
      })),
      alertsFired: report.alertsFired,
      results: report.results.map((r) => ({
        mapKey: r.mapKey,
        sampleSize: r.sampleSize,
        logLoss: Number.isFinite(r.logLoss) ? +r.logLoss.toFixed(4) : null,
        baselineLogLoss: r.baselineLogLoss != null ? +r.baselineLogLoss.toFixed(4) : null,
        promoted: r.promoted,
        reason: r.reason,
        points: r.points,
      })),
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[REFIT-CAL] Error:", error);
    return NextResponse.json({ error: "Calibration refit failed" }, { status: 500 });
  }
}

/** Admin-triggered run; supports ?dryRun=1 to preview without writing. */
export async function POST(request: NextRequest) {
  try {
    const { requireAdmin } = await import("@/lib/api/utils");
    await requireAdmin(request);

    const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";
    const executionId = await startRun("refit-calibration", "manual");
    const lockResult = await withLock(
      "refit-calibration",
      () => runRefit(dryRun),
      { leaseSeconds: 600 }
    );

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
      return NextResponse.json({ error: lockResult.error || "Refit failed" }, { status: 500 });
    }

    const { report, cronResult } = lockResult.result;
    await completeRun(executionId, cronResult);

    return NextResponse.json({
      success: true,
      dryRun,
      windowDays: report.windowDays,
      settledRowsScanned: report.settledRowsScanned,
      keysEvaluated: report.keysEvaluated,
      keysPromoted: report.keysPromoted,
      keysRejected: report.keysRejected,
      keysSkipped: report.keysSkipped,
      divergences: report.divergences.map((d) => ({
        mapKey: d.mapKey,
        sampleSize: d.sampleSize,
        expectedAccuracy: +d.expectedAccuracy.toFixed(4),
        actualAccuracy: +d.actualAccuracy.toFixed(4),
        divergence: +d.divergence.toFixed(4),
      })),
      alertsFired: report.alertsFired,
      results: report.results.map((r) => ({
        mapKey: r.mapKey,
        sampleSize: r.sampleSize,
        logLoss: Number.isFinite(r.logLoss) ? +r.logLoss.toFixed(4) : null,
        baselineLogLoss: r.baselineLogLoss != null ? +r.baselineLogLoss.toFixed(4) : null,
        promoted: r.promoted,
        reason: r.reason,
        points: r.points,
      })),
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[REFIT-CAL] Error:", error);
    return NextResponse.json({ error: "Calibration refit failed" }, { status: 500 });
  }
}
