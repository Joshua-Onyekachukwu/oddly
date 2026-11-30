import { NextResponse } from "next/server";
import { getTrackRecord } from "@/lib/track-record";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/track-record
 *
 * Public aggregate stats for the model's settled prediction track record.
 * No authentication required. Returns aggregate statistics only — no
 * per-fixture or per-user data.
 */
export async function GET() {
  try {
    const data = await getTrackRecord();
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
      { error: "Failed to compute track record", detail: message },
      { status: 500 }
    );
  }
}
