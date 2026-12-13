"use client";

/**
 * "Qualified Picks" card — GET /api/v1/qualified-picks.
 *
 * Surfaces the high-confidence tiers from
 * src/lib/predictions/qualified-picks.ts: Q1 DNB-Home (suspended —
 * live data diverged from backtest), Q2 DC-12, Q3 DC-1X, and the
 * live-validated extreme totals/scoreline tiers Q4–Q10 — all on post-calibration
 * probabilities with a market-agreement check.
 *
 * The endpoint is admin-only (mirrors /api/v1/predictions), so this
 * card renders nothing for sessions that get 401/403 — predictions
 * browsing degrades gracefully rather than showing a broken panel.
 */

import React, { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/providers/AuthProvider";
import { Card, Badge } from "@/components/ui";
import { BettingTooltip, getMarketLabel, getSelectionLabel } from "@/components/ui/BettingTooltip";
import { TIER_INFO, QualifiedTier } from "@/lib/predictions/qualified-picks";

interface QualifiedPick {
  fixtureId: string;
  fixtureLabel?: string;
  kickoffTime?: string | null;
  market: string;
  selection: string;
  tier: QualifiedTier;
  rawProb: number;
  calibratedProb: number;
  odds: number | null;
  impliedProb: number | null;
  agreementOk: boolean | null;
  flags: string[];
  dataQualityScore: number | null;
  settledOutcome: "win" | "loss" | "push" | null;
  sourceId?: string | null;
}

interface QualifiedPicksResponse {
  tiers: Record<QualifiedTier, QualifiedPick[]>;
  stats: {
    candidatesScanned: number;
    qualifiedPerTier: Record<QualifiedTier, number>;
    marketAgreementRejected: number;
    window: { from: string; to: string };
  };
  tierInfo?: Record<
    QualifiedTier,
    { label: string; rule: string; historicalHitRate: string; note?: string }
  >;
  generatedAt: string;
}

const TIER_ORDER: QualifiedTier[] = [
  "Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8", "Q9", "Q10",
];

const TIER_BADGE: Record<
  QualifiedTier,
  { variant: "success" | "default" | "warning" | "info"; className?: string }
> = {
  Q1: { variant: "warning" }, // suspended
  Q2: { variant: "info" },
  Q3: { variant: "default" },
  Q4: { variant: "success" },
  Q5: { variant: "success" },
  Q6: { variant: "success" },
  Q7: { variant: "info" },
  Q8: { variant: "success" },
  Q9: { variant: "success" },
  Q10: { variant: "info" }, // marginal live sample
};

// Canonical market keys → BettingTooltip glossary keys (same map as
// TicketOfTheDayCard — kept local so the card stays self-contained).
const MARKET_TERMS: Record<string, string> = {
  "1x2": "1X2", h2h: "1X2",
  ou: "OU", over_under: "OU", totals: "OU", total_goals: "OU",
  btts: "BTTS", both_teams_to_score: "BTTS",
  dc: "DC", double_chance: "DC",
  dnb: "DNB", draw_no_bet: "DNB",
  homegoals: "HomeGoals", home_goals: "HomeGoals",
  awaygoals: "AwayGoals", away_goals: "AwayGoals",
  ["awaywintoni" + "l"]: "AwayWinToNil", away_win_to_nil: "AwayWinToNil",
  away_wtn: "AwayWinToNil", win_to_nil_away: "AwayWinToNil",
  awaycleansheet: "AwayCleanSheet", away_clean_sheet: "AwayCleanSheet",
};

// Glossary/SHORT_LABELS keys are capitalized ("Over_0.5", "Home") —
// selections arrive lowercase from the API.
function glossaryTerm(raw: string): string {
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : raw;
}

function formatKickoff(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function PickRow({ pick }: { pick: QualifiedPick }) {
  const marketTerm = MARKET_TERMS[(pick.market || "").toLowerCase()] ?? pick.market;
  const noPrice = pick.flags.includes("no_market_price");
  return (
    <div className="flex items-center justify-between gap-[10px] py-[7px]">
      <div className="min-w-0">
        <div className="text-[12px] font-medium text-[#0A0F1C] truncate">
          {pick.fixtureLabel ?? pick.fixtureId}
        </div>
        <div className="text-[10px] text-gray-400 mt-[1px]">
          {pick.kickoffTime && <span>{formatKickoff(pick.kickoffTime)} · </span>}
          <BettingTooltip term={marketTerm}>{getMarketLabel(marketTerm)}</BettingTooltip>
          {" · "}
          <BettingTooltip term={glossaryTerm(pick.selection)}>
            {getSelectionLabel(glossaryTerm(pick.selection))}
          </BettingTooltip>
          {noPrice ? (
            <span className="ml-[4px] text-amber-600">· no market price</span>
          ) : pick.agreementOk === true ? (
            <span className="ml-[4px] text-green-600">· market ✓</span>
          ) : null}
        </div>
      </div>
      <div className="flex-none text-right">
        <span className="text-[12px] font-mono-data font-semibold text-[#0A0F1C]">
          {pick.odds != null ? `@${pick.odds.toFixed(2)}` : "—"}
        </span>
        <span className="block text-[10px] text-gray-400 font-mono-data">
          {(pick.calibratedProb * 100).toFixed(0)}% model
          {pick.rawProb !== pick.calibratedProb && (
            <span className="text-gray-300"> (raw {(pick.rawProb * 100).toFixed(0)}%)</span>
          )}
        </span>
      </div>
    </div>
  );
}

export default function QualifiedPicksCard() {
  const { session } = useAuth();
  const [data, setData] = useState<QualifiedPicksResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  const fetchPicks = useCallback(async () => {
    if (!session?.access_token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/qualified-picks", {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (res.status === 401 || res.status === 403) {
        // Admin-only endpoint — hide rather than show an auth error.
        setHidden(true);
        setData(null);
        return;
      }
      const json = await res.json();
      if (!res.ok || !json?.success) {
        const msg =
          (typeof json?.error === "string" ? json.error : json?.error?.message) ||
          `Request failed (${res.status})`;
        throw new Error(msg);
      }
      setData(json.data as QualifiedPicksResponse);
    } catch (err) {
      console.error("Failed to load qualified picks:", err);
      setError(err instanceof Error ? err.message : "Failed to load qualified picks");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [session?.access_token]);

  useEffect(() => {
    fetchPicks();
  }, [fetchPicks]);

  if (hidden) return null;

  const totalQualified = data
    ? TIER_ORDER.reduce((n, t) => n + (data.tiers[t]?.length ?? 0), 0)
    : 0;

  return (
    <Card className="mb-[20px]">
      <div className="flex items-center justify-between mb-[4px]">
        <div>
          <div className="flex items-center gap-[8px]">
            <h2 className="text-[14px] font-display font-bold text-[#0A0F1C]">
              Qualified Picks
            </h2>
            {data && totalQualified > 0 && (
              <Badge variant="success" size="sm">
                {totalQualified} pick{totalQualified === 1 ? "" : "s"}
              </Badge>
            )}
          </div>
          <p className="text-[11px] text-gray-400">
            Research-validated high-confidence tiers — probabilities shown are post-calibration
          </p>
        </div>
        <button
          onClick={fetchPicks}
          disabled={loading}
          aria-label="Refresh qualified picks"
          className="flex items-center gap-[4px] px-[10px] py-[5px] text-[11px] font-medium text-gray-500 bg-gray-50 hover:bg-gray-100 rounded-[6px] transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        >
          <i className={`ri-refresh-line text-[13px] ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {loading ? (
        <div className="space-y-[8px] mt-[12px]">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-[48px] bg-gray-50 rounded-[10px] animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div className="mt-[12px] flex items-center justify-between gap-[12px] p-[12px] bg-red-50 border border-red-100 rounded-[10px]">
          <div className="flex items-center gap-[8px]">
            <i className="ri-error-warning-line text-[16px] text-red-400" />
            <span className="text-[12px] text-red-600">{error}</span>
          </div>
          <button
            onClick={fetchPicks}
            className="flex-none text-[11px] font-semibold text-red-600 bg-white border border-red-200 px-[10px] py-[4px] rounded-[6px] hover:bg-red-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
          >
            Retry
          </button>
        </div>
      ) : !data ? (
        <div className="mt-[12px] p-[16px] bg-gray-50 rounded-[10px] text-center">
          <p className="text-[12px] text-gray-400">Sign in to see qualified picks.</p>
        </div>
      ) : (
        <div className="mt-[10px] space-y-[12px]">
          {TIER_ORDER.map((tier) => {
            const info = TIER_INFO[tier];
            const picks = data.tiers[tier] ?? [];
            return (
              <div key={tier}>
                <div className="flex items-center gap-[6px] mb-[2px]">
                  <Badge variant={TIER_BADGE[tier].variant} size="sm">
                    {tier}
                  </Badge>
                  <span className="text-[12px] font-semibold text-[#0A0F1C]">
                    {info.label}
                  </span>
                  <span className="text-[10px] text-gray-400">{info.rule}</span>
                </div>
                <p className="text-[10px] text-gray-400 mb-[4px]">
                  Historical hit rate {info.historicalHitRate}
                  {info.note ? ` — ${info.note}` : ""}
                </p>
                {picks.length === 0 ? (
                  <p className="text-[11px] text-gray-300 py-[4px]">
                    No {tier} picks right now.
                  </p>
                ) : (
                  <div className="divide-y divide-gray-100">
                    {picks.map((pick) => (
                      <PickRow
                        key={`${pick.fixtureId}-${pick.market}-${pick.selection}`}
                        pick={pick}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {data && !loading && !error && (
        <p className="text-[10px] text-gray-300 mt-[10px]">
          Scanned {data.stats.candidatesScanned} tier-market predictions
          {data.stats.marketAgreementRejected > 0 &&
            ` · ${data.stats.marketAgreementRejected} dropped on market disagreement`}
          {" · "}next {Math.round(
            (new Date(data.stats.window.to).getTime() -
              new Date(data.stats.window.from).getTime()) /
              3600000
          )}
          h window
        </p>
      )}
    </Card>
  );
}
