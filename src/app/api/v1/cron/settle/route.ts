/**
 * POST /api/v1/cron/settle
 *
 * Settles predictions against actual match results using the ensemble model.
 * Includes cron logging and execution locking.
 *
 * Schedule: every 4 hours (vercel.json)
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { predictMatchEnsemble, checkPredictionOutcome, buildTeamHistoryMaps } from "@/lib/models/ensemble";
import { normalizeTeamName } from "@/lib/football/team-normalizer";
import { syncRecentResults } from "@/lib/sync/results";
import { withLock } from "@/lib/cron/lock";
import { startRun, completeRun, type CronRunResult } from "@/lib/cron/logger";

/**
 * Settle pending daily_tickets rows (ticket-of-the-day track record).
 *
 * Leg outcomes reuse checkPredictionOutcome — the SAME market-outcome
 * logic the prediction settlement above uses. Ticket rule:
 *   - any leg "wrong"            → "lost"
 *   - every leg "void"           → "void"
 *   - otherwise all legs correct/void with ≥1 correct → "won"
 *     (void legs are non-losing: stake back on that leg, accumulator
 *     continues on the rest — standard bookmaker void-leg handling)
 *   - any leg "undetermined"     → row stays pending (retried next run)
 * A ticket is only evaluated once EVERY leg's fixture is finished with
 * scores. Abstained rows (no legs) are marked "void" once their
 * ticket_date has passed — no bet was placed that day.
 *
 * Non-blocking by contract: callers wrap this in try/catch.
 */
async function settleDailyTickets(): Promise<number> {
  // daily_tickets is not yet in generated Database types — cast client.
  const { data: pending, error } = await (supabaseAdmin as any)
    .from("daily_tickets")
    .select("id, ticket_date, status, legs")
    .eq("result", "pending")
    .limit(100);
  if (error) {
    console.error("[SETTLE] daily_tickets lookup failed:", error.message);
    return 0;
  }
  if (!pending || pending.length === 0) return 0;

  const todayUtc = new Date().toISOString().slice(0, 10);
  const settledAt = new Date().toISOString();
  let settledCount = 0;

  for (const row of pending) {
    // Abstained day: nothing was bet — close it out once the day is over.
    if (row.status === "abstained") {
      if (row.ticket_date < todayUtc) {
        await (supabaseAdmin as any)
          .from("daily_tickets")
          .update({ result: "void", settled_at: settledAt })
          .eq("id", row.id)
          .eq("result", "pending");
        settledCount++;
      }
      continue;
    }

    const legs: Array<Record<string, any>> = Array.isArray(row.legs) ? row.legs : [];
    if (legs.length === 0) continue;

    const fixtureIds = [...new Set(legs.map((l) => l.fixtureId).filter(Boolean))] as string[];
    if (fixtureIds.length === 0) continue;

    const { data: fixRows } = await supabaseAdmin
      .from("fixtures")
      .select("id, home_score, away_score, status")
      .in("id", fixtureIds);
    const fixById = new Map((fixRows ?? []).map((f: any) => [f.id, f]));

    // Every leg's fixture must be finished with scores before settling.
    let ready = true;
    for (const id of fixtureIds) {
      const f = fixById.get(id);
      if (!f || f.status !== "finished" || f.home_score == null || f.away_score == null) {
        ready = false;
        break;
      }
    }
    if (!ready) continue;

    const outcomes = legs.map((leg) => {
      const f = fixById.get(leg.fixtureId) as any;
      return checkPredictionOutcome(
        {},
        leg.market,
        leg.selection,
        Number(f.home_score),
        Number(f.away_score)
      );
    });

    let result: "won" | "lost" | "void" | null = null;
    if (outcomes.includes("wrong")) {
      result = "lost";
    } else if (outcomes.every((o) => o === "void")) {
      result = "void";
    } else if (outcomes.every((o) => o === "correct" || o === "void")) {
      // ≥1 non-void leg guaranteed here (all-void handled above).
      result = "won";
    }
    // Any "undetermined" leg → result stays null → row remains pending.
    if (!result) continue;

    const { error: updErr } = await (supabaseAdmin as any)
      .from("daily_tickets")
      .update({ result, settled_at: settledAt })
      .eq("id", row.id)
      .eq("result", "pending");
    if (updErr) {
      console.error(`[SETTLE] daily_tickets update failed for ${row.id}:`, updErr.message);
    } else {
      settledCount++;
    }
  }

  if (settledCount > 0) {
    console.log(`[SETTLE] Settled ${settledCount} daily_tickets rows`);
  }
  return settledCount;
}

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || "",
  process.env.SUPABASE_SERVICE_ROLE_KEY || ""
);

function isAuthorizedCron(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.VERCEL_CRON_SECRET;
  if (!cronSecret) {
    console.error("[CRON] CRITICAL: VERCEL_CRON_SECRET not set");
    return false;
  }
  return authHeader === `Bearer ${cronSecret}`;
}

interface SettleResult {
  settled: number;
  correct: number;
  incorrect: number;
  voided: number;
  undetermined: number;
  archived: number;
  ensembleHits: number;
  ensembleMisses: number;
  fixturesProcessed: number;
}

async function runSettlement(): Promise<SettleResult> {
  const startTime = Date.now();

  // Ingest fresh final scores BEFORE settling so matches that finished
  // since the last sync cron are picked up this run. Non-blocking — a
  // results-source outage must never break settlement.
  try {
    const resultsSync = await syncRecentResults({ daysBack: 3 });
    if (resultsSync.fixturesUpdated > 0) {
      console.log(
        `[SETTLE] Results sync updated ${resultsSync.fixturesUpdated} fixtures ` +
        `(${resultsSync.fixturesFinished} finished)`
      );
    }
  } catch (resultsErr) {
    console.error("[SETTLE] results sync warning (non-blocking):", resultsErr);
  }

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: fixtures, error: fixErr } = await supabaseAdmin
    .from("fixtures")
    .select(
      `id, home_team_id, away_team_id, league_id, kickoff_time,
       home_score, away_score, status,
       home_team:teams!fixtures_home_team_id_fkey(id, canonical_name),
       away_team:teams!fixtures_away_team_id_fkey(id, canonical_name)`
    )
    .eq("status", "finished")
    .not("home_score", "is", null)
    .gte("kickoff_time", sevenDaysAgo)
    .order("kickoff_time", { ascending: false })
    .limit(500);

  if (fixErr || !fixtures) throw new Error(`Failed to load fixtures: ${fixErr?.message}`);

  // Backlog sweep: finished fixtures OLDER than the 7-day window can still
  // hold pending predictions (late result ingestion, backfill fixtures).
  // Discover them via pending predictions so no decided match is stranded.
  const pendingFixtureIds = new Set<string>();
  for (let from = 0; from < 5000; from += 1000) {
    const { data: pend } = await supabaseAdmin
      .from("predictions")
      .select("fixture_id")
      .or("result.is.null,result.eq.pending")
      .range(from, from + 999);
    if (!pend || pend.length === 0) break;
    for (const r of pend) if (r.fixture_id) pendingFixtureIds.add(r.fixture_id);
    if (pend.length < 1000) break;
  }
  const recentIds = new Set(fixtures.map((f) => f.id));
  const backlogIds = [...pendingFixtureIds].filter((id) => !recentIds.has(id));
  const backlogFixtures: typeof fixtures = [];
  for (let i = 0; i < backlogIds.length; i += 200) {
    const { data: bf } = await supabaseAdmin
      .from("fixtures")
      .select(
        `id, home_team_id, away_team_id, league_id, kickoff_time,
         home_score, away_score, status,
         home_team:teams!fixtures_home_team_id_fkey(id, canonical_name),
         away_team:teams!fixtures_away_team_id_fkey(id, canonical_name)`
      )
      .in("id", backlogIds.slice(i, i + 200))
      .eq("status", "finished")
      .not("home_score", "is", null);
    if (bf) backlogFixtures.push(...bf);
  }

  const allFixtures = [...fixtures, ...backlogFixtures];
  console.log(
    `[SETTLE] Processing ${allFixtures.length} finished fixtures ` +
    `(${fixtures.length} recent + ${backlogFixtures.length} backlog)...`
  );

  const fixtureIds = allFixtures.map((f) => f.id);
  // PostgREST caps responses at 1000 rows — with ~34 predictions per fixture
  // and 50+ fixtures this silently drops whole fixtures' predictions,
  // leaving their rows pending forever. Paginate until exhausted.
  const existingPreds: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data: page, error: predErr } = await supabaseAdmin
      .from("predictions")
      .select("id, fixture_id, market, selection, model_probability, model_version, confidence_tier, result")
      .in("fixture_id", fixtureIds)
      .order("id")
      .range(from, from + 999);
    if (predErr) throw new Error(`Failed to load predictions: ${predErr.message}`);
    if (!page || page.length === 0) break;
    existingPreds.push(...page);
    if (page.length < 1000) break;
  }

  const predByFixture: Record<string, Array<any>> = {};
  for (const p of existingPreds || []) {
    if (!predByFixture[p.fixture_id]) predByFixture[p.fixture_id] = [];
    predByFixture[p.fixture_id].push(p);
  }

  // Pre-build Elo/form maps from the FULL finished-fixture history (paginated
  // — PostgREST caps single queries at 1000 rows), so settlement-time ratings
  // match prediction-time ratings exactly.
  const historyMaps = await buildTeamHistoryMaps();
  const eloMap = historyMaps.eloMap;
  const formMap = historyMaps.formMap;

  let settled = 0;
  let correct = 0;
  let incorrect = 0;
  let voided = 0;
  let undetermined = 0;
  let ensembleHits = 0;
  let ensembleMisses = 0;

  // Audit + feed rows collected during settlement (batch-inserted after the loop)
  const settlementEvents: any[] = [];
  const feedRows: any[] = [];

  for (const fixture of allFixtures) {
    const preds = predByFixture[fixture.id] || [];
    if (preds.length === 0) continue;

    const hs = normalizeTeamName((fixture.home_team as any)?.canonical_name || "Home");
    const as = normalizeTeamName((fixture.away_team as any)?.canonical_name || "Away");
    const homeScore = fixture.home_score || 0;
    const awayScore = fixture.away_score || 0;

    const ensemblePred = await predictMatchEnsemble(hs, as, fixture.league_id || undefined, eloMap, formMap as any);
    const pred: Record<string, any> = { ...(ensemblePred?.markets || {}) };
    if (ensemblePred) ensembleHits++;
    else ensembleMisses++;

    if (ensemblePred?.bestPick) {
      const bp = ensemblePred.bestPick;
      pred["smart_selection"] = {
        market: bp.market.startsWith("1X2") ? "1X2" : bp.market.replace(/_\d+\.?\d*$/, "").toLowerCase(),
        selection: bp.market.replace("1X2_", "").replace("OU_", "").replace("DC_", "").replace("BTTS_", "").toLowerCase(),
        probability: bp.probability,
      };
    }

    // Pre-compute failure diagnostics from ensemble output
    const subModelProbs = ensemblePred ? {
      home: ensemblePred.models?.oneXtwo?.home ?? null,
      draw: ensemblePred.models?.oneXtwo?.draw ?? null,
      away: ensemblePred.models?.oneXtwo?.away ?? null,
      over25: ensemblePred.models?.goals?.over25 ?? null,
      bttsYes: ensemblePred.models?.btts?.bttsYes ?? null,
      dc1X: ensemblePred.models?.dc?.dc1X ?? null,
      expectedGoals: ensemblePred.models?.goals?.expectedGoals ?? null,
      signals: ensemblePred.signals ?? null,
    } : null;

    for (const p of preds) {
      if (p.result && p.result !== "pending") continue;
      const outcome = checkPredictionOutcome(pred, p.market, p.selection, homeScore, awayScore);

      // "undetermined" = market/selection can't be mapped to a settlement
      // rule. Leave the prediction pending rather than guess correct/wrong.
      if (outcome === "undetermined") {
        undetermined++;
        continue;
      }

      settled++;
      const isCorrect = outcome === "correct";
      const isVoid = outcome === "void";
      if (isCorrect) correct++;
      else if (isVoid) voided++;
      else incorrect++;

      const settledAt = new Date().toISOString();
      const newResult = isCorrect ? "correct" : isVoid ? "void" : "wrong";

      // Build update payload
      const updatePayload: Record<string, any> = {
        result: newResult,
        settled_at: settledAt,
      };

      // Audit trail: record every first settle (pending/null -> settled).
      // This loop skips already-settled predictions, so unchanged
      // re-settles never reach here and corrections are only logged by
      // whichever code path actually changes `result`.
      settlementEvents.push({
        prediction_id: p.id,
        fixture_id: fixture.id,
        market: p.market,
        selection: p.selection,
        previous_result: p.result || "pending",
        new_result: newResult,
        settled_at: settledAt,
        source: "cron/settle",
        raw_score: { home_score: homeScore, away_score: awayScore, status: fixture.status },
        notes: isCorrect ? null : isVoid ? "settled_void" : "settled_incorrect",
      });

      // Feed row for append-only upsert keyed on prediction_id
      feedRows.push({
        prediction_id: p.id,
        fixture_id: fixture.id,
        market: p.market,
        selection: p.selection,
        model_probability: p.model_probability || 0,
        model_version: p.model_version || ensemblePred?.modelVersion || "v5.1",
        result: newResult,
        match_name: null,
        settled_at: settledAt,
      });

      // On wrong predictions, store failure diagnostics (voids are pushes,
      // not failures — no diagnostics needed).
      if (outcome === "wrong" && ensemblePred) {
        // Model disagreement: std dev of sub-model probabilities for the predicted selection
        const sel = (p.selection || "").toLowerCase();
        let disagreement = 0;
        if (subModelProbs) {
          const probs = [
            subModelProbs.home,
            subModelProbs.draw,
            subModelProbs.away,
          ].filter((v): v is number => v != null);
          if (probs.length > 1) {
            const mean = probs.reduce((s, v) => s + v, 0) / probs.length;
            disagreement = Math.sqrt(probs.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / probs.length);
          }
        }

        // Actual outcome description
        const totalGoals = homeScore + awayScore;
        const outcome = homeScore > awayScore ? "home" : homeScore < awayScore ? "away" : "draw";
        const bothScored = homeScore > 0 && awayScore > 0;

        // Why it failed: compare ensemble prediction to actual
        const ensembleProb = p.model_probability || 0;
        const impliedEdge = ensembleProb - (p.odds_value || 0);

        updatePayload.sub_model_probabilities = subModelProbs;
        updatePayload.model_disagreement = Math.round(disagreement * 10000) / 10000;
        updatePayload.features_used = {
          failure_summary: {
            predicted_selection: sel,
            actual_outcome: outcome,
            actual_score: `${homeScore}-${awayScore}`,
            total_goals: totalGoals,
            both_scored: bothScored,
            ensemble_confidence: ensembleProb,
            model_version: p.model_version || ensemblePred.modelVersion,
            disagreement: Math.round(disagreement * 10000) / 10000,
            key_signals: ensemblePred.signals ? Object.entries(ensemblePred.signals)
              .filter(([, v]: [string, any]) => v && v.strength !== undefined)
              .map(([k, v]: [string, any]) => ({ signal: k, strength: v.strength, direction: v.direction }))
              : [],
            settlement_date: new Date().toISOString(),
          },
        };
      }

      await supabaseAdmin
        .from("predictions")
        .update(updatePayload)
        .eq("id", p.id)
        .eq("result", "pending");
    }
  }

  // Append-only audit trail: one settlement_events row per prediction
  // settled this run (first settles only — see loop above).
  let eventsWritten = 0;
  if (settlementEvents.length > 0) {
    try {
      const BATCH = 200;
      for (let i = 0; i < settlementEvents.length; i += BATCH) {
        const { error: evErr } = await supabaseAdmin
          .from("settlement_events")
          .insert(settlementEvents.slice(i, i + BATCH));
        if (evErr) {
          console.error("[SETTLE] settlement_events insert error:", evErr.message);
        } else {
          eventsWritten += Math.min(BATCH, settlementEvents.length - i);
        }
      }
    } catch (evErr) {
      console.error("[SETTLE] settlement_events warning (non-blocking):", evErr);
    }
  }

  // Archive this run's settlements to settlement_feed via upsert on the
  // prediction_id natural key. Append-only: history is preserved (the DB
  // trigger trims rows older than 90 days). The archive cron remains as
  // an idempotent backstop for predictions settled outside this route
  // (e.g. lib/prediction/tracking.ts).
  let archived = 0;
  if (feedRows.length > 0) {
    try {
      const BATCH = 100;
      for (let i = 0; i < feedRows.length; i += BATCH) {
        const { error: upsertErr } = await supabaseAdmin
          .from("settlement_feed")
          .upsert(feedRows.slice(i, i + BATCH), { onConflict: "prediction_id" });
        if (upsertErr) {
          console.error("[SETTLE] settlement_feed upsert error:", upsertErr.message);
        } else {
          archived += Math.min(BATCH, feedRows.length - i);
        }
      }
      console.log(`[SETTLE] Upserted ${archived} predictions to settlement_feed`);
    } catch (archiveErr) {
      console.error("[SETTLE] Archive warning (non-blocking):", archiveErr);
    }
  }

  // Settle daily_tickets (ticket-of-the-day) rows whose leg fixtures have
  // finished. Non-blocking — a failure here must never break prediction
  // settlement.
  try {
    await settleDailyTickets();
  } catch (ticketErr) {
    console.error("[SETTLE] daily_tickets settlement warning (non-blocking):", ticketErr);
  }

  // Update model_performance after settlement
  if (settled > 0) {
    try {
      // Get recent settled predictions (last 24h) for each market
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: recentSettled } = await supabaseAdmin
        .from("predictions")
        .select("market, model_version, selection, result, model_probability")
        .not("result", "is", null)
        .neq("result", "pending")
        .gte("settled_at", oneDayAgo)
        .limit(10000);

      if (recentSettled && recentSettled.length > 0) {
        // Group by market; accumulate Brier inline (O(n)) — the previous
        // version did a linear .find() per probability, which was O(n²)
        // and could match the wrong row when probabilities collided.
        const byMarket: Record<string, { total: number; correct: number; brierSum: number; probCount: number }> = {};
        for (const p of recentSettled) {
          if (p.result === "void") continue; // pushes are neither hit nor miss
          const mkt = p.market || "unknown";
          if (!byMarket[mkt]) byMarket[mkt] = { total: 0, correct: 0, brierSum: 0, probCount: 0 };
          byMarket[mkt].total++;
          if (p.result === "correct") byMarket[mkt].correct++;
          if (p.model_probability) {
            const actual = p.result === "correct" ? 1 : 0;
            byMarket[mkt].brierSum += Math.pow(p.model_probability - actual, 2);
            byMarket[mkt].probCount++;
          }
        }

        const nowIso = new Date().toISOString();
        for (const [mkt, stats] of Object.entries(byMarket)) {
          const accuracy = stats.total > 0 ? stats.correct / stats.total : 0;
          const brier = stats.probCount > 0 ? stats.brierSum / stats.probCount : 0;

          // Upsert on the (model_version, market, league_id) natural key
          // instead of delete + insert — idempotent across reruns.
          const { error: upsertErr } = await supabaseAdmin
            .from("model_performance")
            .upsert(
              {
                model_version: "v2.0-meta-ensemble",
                market: mkt,
                league_id: null,
                total_predictions: stats.total,
                correct_predictions: stats.correct,
                brier_score: Math.round(brier * 10000) / 10000,
                calibration_data: {
                  source: "settle_cron",
                  accuracy_pct: Math.round(accuracy * 1000) / 10,
                  avg_brier: Math.round(brier * 10000) / 10000,
                  tracked_at: nowIso,
                  window: "24h",
                },
                period_start: oneDayAgo,
                period_end: nowIso,
              },
              { onConflict: "model_version,market,league_id" }
            );

          if (upsertErr) {
            console.error(`[SETTLE] model_performance upsert error for ${mkt}:`, upsertErr.message);
          } else {
            console.log(`[SETTLE] Updated model_performance for ${mkt}: ${(accuracy * 100).toFixed(1)}% (${stats.total} predictions)`);
          }
        }
      }
    } catch (perfErr) {
      console.error("[SETTLE] model_performance update warning (non-blocking):", perfErr);
    }
  }

  const duration = Date.now() - startTime;
  console.log(
    `[SETTLE] Done: ${settled} settled, ${correct} correct, ${incorrect} incorrect, ` +
    `${voided} void, ${undetermined} undetermined ` +
    `(${ensembleHits} ensemble, ${ensembleMisses} fallback, ${eventsWritten} audit events) (${duration}ms)`
  );

  return { settled, correct, incorrect, voided, undetermined, archived, ensembleHits, ensembleMisses, fixturesProcessed: allFixtures.length };
}

export async function POST(request: NextRequest) {
  try {
    const { requireAdmin } = await import("@/lib/api/utils");
    await requireAdmin(request);

    console.log("[MANUAL] Settlement triggered from admin");
    const executionId = await startRun("settle", "manual");
    const lockResult = await withLock("settle", runSettlement, { leaseSeconds: 600 });

    if (!lockResult.acquired) {
      await completeRun(executionId, { status: "SKIPPED", errorMessage: lockResult.error });
      return NextResponse.json({ success: true, skipped: true, reason: lockResult.error });
    }

    if (lockResult.error) {
      await completeRun(executionId, {
        status: "FAILED",
        errorMessage: lockResult.error,
        durationMs: lockResult.durationMs,
      });
      return NextResponse.json({ error: lockResult.error }, { status: 500 });
    }

    const result = lockResult.result!;
    const accuracy = result.settled > 0 ? ((result.correct / result.settled) * 100).toFixed(1) + "%" : "N/A";

    const cronResult: CronRunResult = {
      status: "SUCCESS",
      recordsProcessed: result.fixturesProcessed,
      predictionsSettled: result.settled,
      recordsCreated: result.archived,
      metadata: {
        correct: result.correct,
        incorrect: result.incorrect,
        voided: result.voided,
        undetermined: result.undetermined,
        accuracy,
        ensembleHits: result.ensembleHits,
        ensembleMisses: result.ensembleMisses,
      },
    };

    await completeRun(executionId, cronResult);

    return NextResponse.json({
      success: true,
      model: "meta-ensemble-v2.0",
      settled: result.settled,
      correct: result.correct,
      incorrect: result.incorrect,
      voided: result.voided,
      undetermined: result.undetermined,
      accuracy,
      ensembleHits: result.ensembleHits,
      ensembleMisses: result.ensembleMisses,
      fixturesProcessed: result.fixturesProcessed,
      archived: result.archived,
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[SETTLE] Error:", error);
    return NextResponse.json({ error: "Settle failed" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const executionId = await startRun("settle", "cron");
    const lockResult = await withLock("settle", runSettlement, { leaseSeconds: 600 });

    if (!lockResult.acquired) {
      await completeRun(executionId, { status: "SKIPPED", errorMessage: lockResult.error });
      return NextResponse.json({ success: true, skipped: true, reason: lockResult.error });
    }

    if (lockResult.error) {
      await completeRun(executionId, {
        status: "FAILED",
        errorMessage: lockResult.error,
        durationMs: lockResult.durationMs,
      });
      return NextResponse.json({ error: lockResult.error }, { status: 500 });
    }

    const result = lockResult.result!;
    const accuracy = result.settled > 0 ? ((result.correct / result.settled) * 100).toFixed(1) + "%" : "N/A";

    const cronResult: CronRunResult = {
      status: "SUCCESS",
      recordsProcessed: result.fixturesProcessed,
      predictionsSettled: result.settled,
      recordsCreated: result.archived,
      metadata: {
        correct: result.correct,
        incorrect: result.incorrect,
        voided: result.voided,
        undetermined: result.undetermined,
        accuracy,
        ensembleHits: result.ensembleHits,
        ensembleMisses: result.ensembleMisses,
      },
    };

    await completeRun(executionId, cronResult);

    return NextResponse.json({
      success: true,
      model: "meta-ensemble-v2.0",
      settled: result.settled,
      correct: result.correct,
      incorrect: result.incorrect,
      voided: result.voided,
      undetermined: result.undetermined,
      accuracy,
      ensembleHits: result.ensembleHits,
      ensembleMisses: result.ensembleMisses,
      fixturesProcessed: result.fixturesProcessed,
      archived: result.archived,
      duration: `${lockResult.durationMs}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[SETTLE] Error:", error);
    return NextResponse.json({ error: "Settle failed" }, { status: 500 });
  }
}
