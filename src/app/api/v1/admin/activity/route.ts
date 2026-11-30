/**
 * GET /api/v1/admin/activity
 *
 * Recent admin_activity_log entries for the admin dashboard.
 * Service-role read — the table's RLS only permits service_role, so
 * client-side anon reads always fail (this endpoint exists for that).
 * Admin only.
 *
 * Query params: limit (default 10, max 50)
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { requireAdmin, internalError } from "@/lib/api/utils";

const supabaseAdmin = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);

    const { searchParams } = new URL(request.url);
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "10", 10) || 10));

    const { data, error } = await supabaseAdmin
      .from("admin_activity_log")
      .select("id, action, target_type, target_id, details, admin_id, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      console.error("[ADMIN-ACTIVITY] query failed:", error.message);
      return internalError("Failed to load activity log");
    }

    // Resolve admin display names in one batch.
    const adminIds = [...new Set((data || []).map((r) => r.admin_id).filter(Boolean))] as string[];
    const nameById = new Map<string, string | null>();
    if (adminIds.length) {
      const { data: profiles } = await supabaseAdmin
        .from("profiles")
        .select("id, display_name")
        .in("id", adminIds);
      for (const p of profiles || []) {
        nameById.set(p.id, p.display_name || null);
      }
    }

    const rows = (data || []).map((r) => ({
      ...r,
      profiles: r.admin_id ? { display_name: nameById.get(r.admin_id) ?? null } : null,
    }));

    return NextResponse.json({ success: true, data: rows });
  } catch (error) {
    console.error("[ADMIN-ACTIVITY] error:", error);
    return internalError("Activity log failed");
  }
}
