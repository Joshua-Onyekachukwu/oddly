import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

/**
 * Public model track-record aggregation.
 *
 * Scans settled rows in the `predictions` table (last WINDOW_DAYS days, capped
 * at MAX_ROWS) and computes accuracy / calibration statistics. Used by both
 * the public API route (`/api/v1/track-record`) and the public marketing page
 * (`/track-record`) so numbers are never duplicated or fabricated.
 */

const supabaseAdmin = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const WINDOW_DAYS = 90;
const MAX_ROWS = 20000;
const PAGE_SIZE = 1000;
export const MIN_SAMPLE_SIZE = 10;

export interface CalibrationBand {
  label: string;
  min: number;
  max: number | null; // null = open-ended upper bound
  settled: number;
  correct: number;
  /** null when settled < MIN_SAMPLE_SIZE */
  accuracy: number | null;
  sufficient: boolean;
}

export interface MarketTrackRecord {
  market: string;
  settled: number;
  correct: number;
  wrong: number;
  /** null when settled < MIN_SAMPLE_SIZE */
  accuracy: number | null;
  sufficient: boolean;
  avgPredictedProbability: number | null;
  bands: CalibrationBand[];
}

export interface DailyPoint {
  /** YYYY-MM-DD */
  date: string;
  settled: number;
  correct: number;
  /** null when settled === 0 */
  accuracy: number | null;
}

export interface TrackRecordResponse {
  generatedAt: string;
  window: {
    days: number;
    start: string;
    end: string;
    rowsScanned: number;
    capped: boolean;
  };
  overall: {
    settled: number;
    correct: number;
    wrong: number;
    void: number;
    /** percentage 0-100, null when insufficient */
    accuracy: number | null;
    sufficient: boolean;
    avgPredictedProbability: number | null;
    /** mean squared error of predicted prob vs outcome (0-1) */
    brierScore: number | null;
    /** empirical hit rate vs avg predicted prob, as percentages */
    calibration: {
      avgPredictedProbability: number | null;
      actualAccuracy: number | null;
    };
    earliestSettledAt: string | null;
    latestSettledAt: string | null;
    bands: CalibrationBand[];
  };
  markets: MarketTrackRecord[];
  daily: DailyPoint[];
  minSampleSize: number;
}

const BAND_DEFS: { label: string; min: number; max: number | null }[] = [
  { label: "<40%", min: 0, max: 0.4 },
  { label: "40–60%", min: 0.4, max: 0.6 },
  { label: "60–80%", min: 0.6, max: 0.8 },
  { label: ">80%", min: 0.8, max: null },
];

interface Row {
  market: string | null;
  model_probability: number | null;
  result: string | null;
  settled_at: string | null;
}

function bandIndex(p: number): number {
  if (p < 0.4) return 0;
  if (p < 0.6) return 1;
  if (p < 0.8) return 2;
  return 3;
}

function pct(correct: number, settled: number): number | null {
  if (settled < MIN_SAMPLE_SIZE) return null;
  return Math.round((correct / settled) * 1000) / 10;
}

function buildBands(
  rows: { prob: number; correct: boolean }[]
): CalibrationBand[] {
  const buckets = BAND_DEFS.map((b) => ({ ...b, settled: 0, correct: 0 }));
  for (const r of rows) {
    const b = buckets[bandIndex(r.prob)];
    b.settled++;
    if (r.correct) b.correct++;
  }
  return buckets.map((b) => ({
    label: b.label,
    min: b.min,
    max: b.max,
    settled: b.settled,
    correct: b.correct,
    accuracy: pct(b.correct, b.settled),
    sufficient: b.settled >= MIN_SAMPLE_SIZE,
  }));
}

export async function getTrackRecord(): Promise<TrackRecordResponse> {
  const now = new Date();
  const windowStart = new Date(now.getTime() - WINDOW_DAYS * 86400000);

  // Paginate through settled rows (PostgREST caps at 1000/request).
  const rows: Row[] = [];
  let capped = false;
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const to = Math.min(from + PAGE_SIZE - 1, MAX_ROWS - 1);
    const { data, error } = await supabaseAdmin
      .from("predictions")
      .select("market, model_probability, result, settled_at")
      .in("result", ["correct", "wrong", "void"])
      .gte("settled_at", windowStart.toISOString())
      .order("settled_at", { ascending: false })
      .range(from, to);
    if (error) throw new Error(`track-record query failed: ${error.message}`);
    const batch = (data || []) as Row[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    if (from + PAGE_SIZE >= MAX_ROWS) capped = true;
  }

  // --- Aggregate -----------------------------------------------------------

  const scored: { prob: number; correct: boolean }[] = [];
  let correct = 0;
  let wrong = 0;
  let voidCount = 0;
  let probSum = 0;
  let probCount = 0;
  let brierSum = 0;
  let brierCount = 0;
  let earliest: string | null = null;
  let latest: string | null = null;

  // Per-market accumulators
  interface MarketAcc {
    market: string;
    settled: number;
    correct: number;
    wrong: number;
    probSum: number;
    probCount: number;
    scored: { prob: number; correct: boolean }[];
  }
  const marketMap = new Map<string, MarketAcc>();

  // Daily accumulators keyed by YYYY-MM-DD
  const dayMap = new Map<string, { settled: number; correct: number }>();

  for (const r of rows) {
    const settledAt = r.settled_at;
    if (settledAt) {
      if (!earliest || settledAt < earliest) earliest = settledAt;
      if (!latest || settledAt > latest) latest = settledAt;
    }

    if (r.result === "void") {
      voidCount++;
      continue;
    }

    if (settledAt) {
      const day = settledAt.slice(0, 10);
      const d = dayMap.get(day) || { settled: 0, correct: 0 };
      d.settled++;
      if (r.result === "correct") d.correct++;
      dayMap.set(day, d);
    }

    const market = r.market || "Unknown";
    let acc = marketMap.get(market);
    if (!acc) {
      acc = { market, settled: 0, correct: 0, wrong: 0, probSum: 0, probCount: 0, scored: [] };
      marketMap.set(market, acc);
    }
    acc.settled++;

    const isCorrect = r.result === "correct";
    const prob = typeof r.model_probability === "number" ? r.model_probability : null;

    if (r.result === "correct") { correct++; acc.correct++; }
    else { wrong++; acc.wrong++; }

    if (prob !== null) {
      const outcome = isCorrect ? 1 : 0;
      scored.push({ prob, correct: isCorrect });
      acc.scored.push({ prob, correct: isCorrect });
      probSum += prob;
      probCount++;
      acc.probSum += prob;
      acc.probCount++;
      brierSum += (prob - outcome) * (prob - outcome);
      brierCount++;
    }
  }

  const settled = correct + wrong;
  const markets: MarketTrackRecord[] = [...marketMap.values()]
    .filter((m) => m.correct + m.wrong > 0)
    .map((m) => {
      const mSettled = m.correct + m.wrong;
      return {
        market: m.market,
        settled: mSettled,
        correct: m.correct,
        wrong: m.wrong,
        accuracy: pct(m.correct, mSettled),
        sufficient: mSettled >= MIN_SAMPLE_SIZE,
        avgPredictedProbability:
          m.probCount > 0 ? Math.round((m.probSum / m.probCount) * 1000) / 1000 : null,
        bands: buildBands(m.scored),
      };
    })
    .sort((a, b) => b.settled - a.settled);

  // Last 30 days of daily trend (fill missing days with zeros)
  const daily: DailyPoint[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const agg = dayMap.get(key);
    const s = agg?.settled || 0;
    const c = agg?.correct || 0;
    daily.push({
      date: key,
      settled: s,
      correct: c,
      accuracy: s > 0 ? Math.round((c / s) * 1000) / 10 : null,
    });
  }

  return {
    generatedAt: now.toISOString(),
    window: {
      days: WINDOW_DAYS,
      start: windowStart.toISOString(),
      end: now.toISOString(),
      rowsScanned: rows.length,
      capped,
    },
    overall: {
      settled,
      correct,
      wrong,
      void: voidCount,
      accuracy: pct(correct, settled),
      sufficient: settled >= MIN_SAMPLE_SIZE,
      avgPredictedProbability:
        probCount > 0 ? Math.round((probSum / probCount) * 1000) / 1000 : null,
      brierScore: brierCount > 0 ? Math.round((brierSum / brierCount) * 10000) / 10000 : null,
      calibration: {
        avgPredictedProbability:
          probCount > 0 ? Math.round((probSum / probCount) * 1000) / 1000 : null,
        actualAccuracy:
          settled >= MIN_SAMPLE_SIZE ? Math.round((correct / settled) * 1000) / 1000 : null,
      },
      earliestSettledAt: earliest,
      latestSettledAt: latest,
      bands: buildBands(scored),
    },
    markets,
    daily,
    minSampleSize: MIN_SAMPLE_SIZE,
  };
}
