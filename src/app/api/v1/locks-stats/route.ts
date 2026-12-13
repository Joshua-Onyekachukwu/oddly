import { NextResponse } from "next/server";
import { getLocksStats } from "@/lib/locks-stats";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/locks-stats
 *
 * Public per-tier LIVE settled hit rates for the qualified-pick tiers
 * (Q1–Q10), computed from settled `predictions` rows at/above each
 * tier's calibrated-probability gate. Powers the public /locks
 * marketing page.
 *
 * No authentication required. Returns aggregate statistics only — no
 * per-fixture or per-user data. Tiers below the minimum sample size
 * return hitRate: null rather than a misleading rate.
 */
export async function GET() {
  try {
    const data = await getLocksStats();
    const response = NextResponse.json(data);
    // Public traffic: cache at the CDN/edge for 1h, serve stale for 2h.
    response.headers.set(
      "Cache-Control",
      "public, s-maxage=3600, stale-while-revalidate=7200"
    );
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: "Failed to compute locks stats", detail: message },
      { status: 500 }
    );
  }
}
