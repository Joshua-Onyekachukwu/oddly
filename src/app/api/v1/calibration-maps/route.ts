/**
 * GET /api/v1/calibration-maps
 *
 * Returns the ACTIVE probability-calibration tables as JSON so client
 * components can apply src/lib/models/calibration.ts's
 * calibrateProbability() isomorphically (the module is dependency-free
 * apart from the pure rollover engine helpers).
 *
 * Response data:
 *   maps: Record<mapKey, { points: [{ p, calibrated }] }>
 *
 * `maps` is the effective set — built-in CALIBRATION_MAPS merged with
 * any DB champion overrides from `calibration_map_versions`
 * (primeCalibrationOverrides, TTL 15 min). Clients should call
 * installCalibrationMaps(maps) once, then use calibrateProbability()
 * synchronously. If this route fails, calibrateProbability still works
 * with the built-in constants — the page degrades gracefully.
 *
 * Auth: any authenticated user (same Bearer-token posture as
 * /api/v1/qualified-picks). Rate limited per user.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  requireAuth,
  checkRateLimit,
  addRateLimitHeaders,
  successResponse,
  internalError,
  AuthError,
} from "@/lib/api/utils";
import {
  primeCalibrationOverrides,
  getEffectiveCalibrationMaps,
} from "@/lib/models/calibration";

export async function GET(request: NextRequest) {
  try {
    const { user } = await requireAuth(request);

    const rl = checkRateLimit(`calibration-maps:${user.id}`, request, 30, 60_000);
    if (!rl.allowed) {
      return addRateLimitHeaders(
        NextResponse.json({ success: false, error: "Rate limit exceeded" }, { status: 429 }),
        rl.remaining,
        rl.resetAt
      );
    }

    // Load DB-fitted calibration champions (TTL-throttled, never throws).
    await primeCalibrationOverrides();

    const response = successResponse({
      maps: getEffectiveCalibrationMaps(),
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
    console.error("[CALIBRATION-MAPS] failed:", error);
    return internalError("Calibration maps failed");
  }
}
