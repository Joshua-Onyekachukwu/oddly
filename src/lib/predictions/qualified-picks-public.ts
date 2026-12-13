import { fetchRolloverCandidates } from "@/lib/rollover/candidates";
import { canonicalMarket } from "@/lib/rollover/engine";
import { primeCalibrationOverrides } from "@/lib/models/calibration";
import {
  selectQualifiedPicks,
  normalizeSelection,
  TIER_INFO,
  TIER_SUSPENDED,
  TIER_MARKETS,
  LIVE_VALIDATED_TIERS,
  type QualifiedPickInput,
  type QualifiedTier,
} from "./qualified-picks";

/**
 * Public-safe view of today's qualified picks for the /locks marketing
 * page. Runs the SAME pipeline as GET /api/v1/qualified-picks
 * (fetchRolloverCandidates → market-agreement gate →
 * selectQualifiedPicks) but returns a sanitized shape: no source row
 * ids, no data-quality internals — just fixture label, kickoff, tier,
 * selection, calibrated probability and odds when a market price
 * existed.
 *
 * Suspended tiers never produce picks (the selector gates them off);
 * backtest tiers are included but flagged `tierStatus: "backtest"` so
 * the page can label them honestly.
 */

export type PublicTierStatus = "live" | "backtest" | "suspended";

export interface PublicQualifiedPick {
  fixtureLabel: string;
  kickoffTime: string | null;
  tier: QualifiedTier;
  tierLabel: string;
  tierStatus: PublicTierStatus;
  /** Canonical market key ("ou" | "homegoals" | "awaygoals" | scoreline binaries | "dc" | "dnb"). */
  market: string;
  /** Normalized selection key ("over_0.5" | "under_4.5" | ...). */
  selection: string;
  /** Human-readable selection, e.g. "Over 0.5 goals". */
  selectionLabel: string;
  /** Post-calibration probability that passed the tier gate, 0..1. */
  calibratedProb: number;
  /** Best decimal odds, or null when no market price existed. */
  odds: number | null;
  flags: string[];
}

export interface PublicQualifiedPicksResult {
  picks: PublicQualifiedPick[];
  windowHours: number;
  candidatesScanned: number;
  generatedAt: string;
}

const DEFAULT_WINDOW_HOURS = 72;
const MAX_WINDOW_HOURS = 168;
const MAX_PICKS = 24;

function tierStatusOf(tier: QualifiedTier): PublicTierStatus {
  if (TIER_SUSPENDED.has(tier)) return "suspended";
  // Live-validated tiers only (Q4–Q10); Q2/Q3 stay "backtest".
  return LIVE_VALIDATED_TIERS.includes(tier) ? "live" : "backtest";
}

const SELECTION_LABELS: Record<string, string> = {
  home: "Home win (draw no bet)",
  away: "Away win (draw no bet)",
  "12": "Home or Away — no draw",
  "1x": "Home or Draw",
  x2: "Draw or Away",
};

function selectionLabel(market: string, selection: string): string {
  const custom = SELECTION_LABELS[selection];
  if (custom) return custom;
  // Binary scoreline markets (clean sheet / win-to-nil): "yes"/"no".
  if (selection === "yes" || selection === "no") {
    if (market === "awaywintoni" + "l") return `Away win to nil: ${selection}`;
    if (market === "homewintoni" + "l") return `Home win to nil: ${selection}`;
    if (market === "awaycleansheet") return `Away clean sheet: ${selection}`;
    if (market === "homecleansheet") return `Home clean sheet: ${selection}`;
    return selection;
  }
  const m = /^([a-z]+)_(\d+(?:\.\d+)?)$/.exec(selection);
  if (m) {
    const side = m[1] === "over" ? "Over" : "Under";
    const line = m[2];
    if (market === "homegoals") return `Home team ${side.toLowerCase()} ${line} goals`;
    if (market === "awaygoals") return `Away team ${side.toLowerCase()} ${line} goals`;
    return `Total ${side.toLowerCase()} ${line} goals`;
  }
  return selection;
}

export async function getPublicQualifiedPicks(
  hours: number = DEFAULT_WINDOW_HOURS
): Promise<PublicQualifiedPicksResult> {
  const windowHours = Math.min(Math.max(hours, 1), MAX_WINDOW_HOURS);
  const windowFrom = new Date();
  const windowTo = new Date(Date.now() + windowHours * 60 * 60 * 1000);

  const bundle = await fetchRolloverCandidates(windowFrom, windowTo);

  // Best decimal odds per (fixture, canonical market, normalized selection)
  // — identical keying to the admin API route.
  const oddsByKey = new Map<string, number>();
  for (const c of bundle.candidates) {
    const sel = normalizeSelection(c.market, c.selection);
    if (!sel) continue;
    const key = `${c.fixtureId}|${canonicalMarket(c.market)}|${sel}`;
    const prev = oddsByKey.get(key);
    if (prev == null || c.odds > prev) oddsByKey.set(key, c.odds);
  }

  const inputs: QualifiedPickInput[] = [];
  for (const p of bundle.latestPreds) {
    const market = canonicalMarket(p.market);
    if (!TIER_MARKETS.has(market)) continue;
    const sel = normalizeSelection(market, p.selection);
    if (!sel) continue;

    const fixture = bundle.fixtureById.get(p.fixture_id);
    const homeRel = Array.isArray(fixture?.home) ? fixture?.home[0] : fixture?.home;
    const awayRel = Array.isArray(fixture?.away) ? fixture?.away[0] : fixture?.away;
    const home = homeRel?.canonical_name ?? "Home";
    const away = awayRel?.canonical_name ?? "Away";

    inputs.push({
      fixtureId: p.fixture_id,
      fixtureLabel: `${home} vs ${away}`,
      kickoffTime: fixture?.kickoff_time ?? null,
      market: p.market,
      selection: p.selection,
      modelProbability: Number(p.model_probability),
      odds: oddsByKey.get(`${p.fixture_id}|${market}|${sel}`) ?? null,
      dataQualityScore:
        p.data_quality_score != null ? Number(p.data_quality_score) : null,
      result: p.result ?? null,
      sourceId: p.id,
    });
  }

  await primeCalibrationOverrides();

  const { tiers, stats } = selectQualifiedPicks(inputs);

  const picks: PublicQualifiedPick[] = [];
  for (const tier of Object.keys(tiers) as QualifiedTier[]) {
    for (const pick of tiers[tier]) {
      picks.push({
        fixtureLabel: pick.fixtureLabel ?? "Fixture",
        kickoffTime: pick.kickoffTime ?? null,
        tier: pick.tier,
        tierLabel: TIER_INFO[pick.tier].label,
        tierStatus: tierStatusOf(pick.tier),
        market: pick.market,
        selection: pick.selection,
        selectionLabel: selectionLabel(pick.market, pick.selection),
        calibratedProb: Math.round(pick.calibratedProb * 1000) / 1000,
        odds: pick.odds,
        flags: pick.flags,
      });
    }
  }

  // Deterministic public ordering: soonest kickoff first, then highest
  // calibrated confidence. Capped so the page stays scannable.
  picks.sort(
    (a, b) =>
      String(a.kickoffTime ?? "").localeCompare(String(b.kickoffTime ?? "")) ||
      b.calibratedProb - a.calibratedProb
  );

  return {
    picks: picks.slice(0, MAX_PICKS),
    windowHours,
    candidatesScanned: stats.candidatesScanned,
    generatedAt: new Date().toISOString(),
  };
}
