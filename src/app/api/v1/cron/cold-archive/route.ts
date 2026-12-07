/**
 * GET/POST /api/v1/cron/cold-archive
 *
 * Moves bulky, rarely-read rows out of Supabase into Convex cold storage,
 * then deletes them from Supabase. Runs weekly.
 *
 * Targets (retention chosen beyond every hot read window):
 *  - settlement_events > 180d  (append-only audit log; admin reads recent)
 *  - settled predictions > 400d (beyond the 365d calibration-refit window
 *    and the 90d track-record window; full row incl. JSONB snapshots kept
 *    in Convex coldArchive)
 *
 * Safety: rows are only deleted AFTER the Convex ingest succeeds, and
 * ingestBatch dedupes on (kind, sourceId) so retries are idempotent.
 * Also reports DB size and fires a DRIFT alert past thresholds.
 */

import { NextRequest, NextResponse } from "next/server";
import { withLock } from "@/lib/cron/lock";
import { startRun, completeRun } from "@/lib/cron/logger";
import { createServiceClient } from "@/lib/supabase/server";
import { archiveRows } from "@/lib/archive/cold-storage";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const EVENTS_RETENTION_DAYS = 180;
const PREDICTIONS_RETENTION_DAYS = 400;
const BATCH = 100;
const DB_SIZE_WARN_BYTES = 400 * 1024 * 1024; // 400 MB of 500 MB free-tier
const DB_SIZE_CRIT_BYTES = 460 * 1024 * 1024;

function isAuthorizedCron(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.VERCEL_CRON_SECRET;
  if (!cronSecret) {
    console.error("[CRON] CRITICAL: VERCEL_CRON_SECRET not set");
    return false;
  }
  return authHeader === `Bearer ${cronSecret}`;
}

async function getDbSizeBytes(supabase: ReturnType<typeof createServiceClient>): Promise<number | null> {
  const { data, error } = await supabase.rpc("db_size_bytes" as never);
  if (error || typeof data !== "number") return null;
  return data;
}

async function archiveAndDelete(opts: {
  kind: string;
  table: "settlement_events" | "predictions";
  cutoffIso: string;
  dateColumn: string;
}): Promise<{ archived: number; deleted: number; failed: number }> {
  const supabase = createServiceClient();
  let archived = 0;
  let deleted = 0;
  let failed = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { data: rows, error } = await supabase
      .from(opts.table)
      .select("*")
      .lt(opts.dateColumn, opts.cutoffIso)
      .order(opts.dateColumn, { ascending: true })
      .limit(BATCH);
    if (error) throw new Error(`${opts.table} fetch failed: ${error.message}`);
    if (!rows || rows.length === 0) break;

    // Copy to Convex first — only delete on success.
    const { inserted } = await archiveRows(opts.kind, opts.table, rows as Record<string, unknown>[]);
    archived += inserted;

    const ids = (rows as { id: string }[]).map((r) => r.id);
    const { error: delErr } = await supabase
      .from(opts.table)
      .delete()
      .in("id", ids);
    if (delErr) {
      // FK or other constraint — leave rows in place, they'll retry next run.
      failed += ids.length;
      console.error(`[COLD-ARCHIVE] delete failed for ${opts.table}:`, delErr.message);
      break;
    }
    deleted += ids.length;
    if (rows.length < BATCH) break;
  }

  return { archived, deleted, failed };
}

async function runColdArchive() {
  const supabase = createServiceClient();
  const now = Date.now();
  const eventsCutoff = new Date(now - EVENTS_RETENTION_DAYS * 86400000).toISOString();
  const predsCutoff = new Date(now - PREDICTIONS_RETENTION_DAYS * 86400000).toISOString();

  const events = await archiveAndDelete({
    kind: "settlement_event",
    table: "settlement_events",
    cutoffIso: eventsCutoff,
    dateColumn: "created_at",
  });

  // Predictions: .lt("settled_at", cutoff) automatically excludes pending
  // rows (settled_at is null for undecided predictions) — only decided rows
  // older than the retention window are archived.
  const preds = await archiveAndDelete({
    kind: "settled_prediction",
    table: "predictions",
    cutoffIso: predsCutoff,
    dateColumn: "settled_at",
  });

  // DB size guard
  const dbBytes = await getDbSizeBytes(supabase);
  let sizeAlert: string | null = null;
  if (dbBytes !== null) {
    if (dbBytes >= DB_SIZE_CRIT_BYTES) sizeAlert = "CRITICAL";
    else if (dbBytes >= DB_SIZE_WARN_BYTES) sizeAlert = "WARNING";
    if (sizeAlert) {
      try {
        await supabase.rpc("log_cron_alert", {
          p_job_name: "cold-archive",
          p_alert_type: "DRIFT",
          p_severity: sizeAlert,
          p_message: `Supabase DB size ${(dbBytes / 1024 / 1024).toFixed(0)}MB exceeds ${sizeAlert === "CRITICAL" ? "460" : "400"}MB threshold — consider lowering archive retention or expanding plan`,
          p_metric_value: dbBytes,
          p_threshold: DB_SIZE_WARN_BYTES,
        });
      } catch {}
    }
  }

  return { events, preds, dbSizeBytes: dbBytes, dbSizeAlert: sizeAlert };
}

async function handle(request: NextRequest, admin: boolean) {
  try {
    if (admin) {
      const { requireAdmin } = await import("@/lib/api/utils");
      await requireAdmin(request);
    } else if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const executionId = await startRun("cold-archive", admin ? "manual" : "cron");
    const lockResult = await withLock("cold-archive", runColdArchive, { leaseSeconds: 300 });

    if (!lockResult.acquired) {
      await completeRun(executionId, { status: "SKIPPED", errorMessage: lockResult.error });
      return NextResponse.json({ success: true, skipped: true, reason: lockResult.error });
    }
    if (lockResult.error) {
      await completeRun(executionId, { status: "FAILED", errorMessage: lockResult.error, durationMs: lockResult.durationMs });
      return NextResponse.json({ error: lockResult.error }, { status: 500 });
    }

    const result = lockResult.result!;
    await completeRun(executionId, {
      status: "SUCCESS",
      recordsCreated: result.preds.deleted + result.events.deleted,
      durationMs: lockResult.durationMs,
    });

    return NextResponse.json({
      success: true,
      settlement_events: result.events,
      predictions: result.preds,
      db_size_bytes: result.dbSizeBytes,
      db_size_alert: result.dbSizeAlert,
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error("[COLD-ARCHIVE] Error:", error.message);
    return NextResponse.json({ error: "Cold archive failed" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return handle(request, true);
}

export async function GET(request: NextRequest) {
  return handle(request, false);
}
