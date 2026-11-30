"use client";

import * as React from "react";
import { useAuth } from "@/providers/AuthProvider";
import { PageHeader, Card, Button, EmptyState } from "@/components/ui";

interface Recommendation {
  fixtureId: string;
  match: string;
  league: string;
  kickoff: string;
  kickoffLocal: string;
  market: string;
  selection: string;
  selectionName: string;
  modelProbability: number;
  bookmakerOdds: number;
  impliedProbability: number;
  edge: number;
  expectedValue: number;
  confidence: string;
  tier: string;
  reasoning: string;
}

interface BetslipSelection {
  fixtureId: string;
  match: string;
  market: string;
  selection: string;
  odds: number;
  modelProbability: number;
  edge: number;
  tier: string;
  reasoning: string;
}

interface Betslip {
  id: string;
  createdAt: string;
  bookmaker: string;
  selections: BetslipSelection[];
  summary: {
    totalLegs: number;
    combinedOdds: number;
    stake: number;
    potentialReturn: number;
    profit: number;
    combinedProbability: number;
    avgEdge: number;
    riskLevel: string;
    kellyStake: number;
  };
  risk: {
    approved: boolean;
    riskScore: number;
    risks: { level: string; message: string }[];
  };
  warnings: string[];
  status: string;
  instructions: string;
}

const TIER_COLORS: Record<string, string> = {
  ELITE: "bg-emerald-50 text-emerald-600 border-emerald-200",
  HIGH: "bg-amber-50 text-amber-600 border-amber-200",
  VALUE: "bg-blue-50 text-blue-600 border-blue-200",
  WATCH: "bg-gray-100 text-gray-500 border-gray-200",
};

const BOOKMAKERS = [
  { id: "sportybet", name: "SportyBet", color: "#FF6600" },
  { id: "bet9ja", name: "Bet9ja", color: "#00A651" },
  { id: "betking", name: "BetKing", color: "#1E3A8A" },
  { id: "1xbet", name: "1xBet", color: "#004C99" },
];

export default function BettingAgentPage() {
  const { session } = useAuth();

  // State
  const [loading, setLoading] = React.useState(false);
  const [hasFetched, setHasFetched] = React.useState(false);
  const [recommendations, setRecommendations] = React.useState<Recommendation[]>([]);
  const [selectedPicks, setSelectedPicks] = React.useState<BetslipSelection[]>([]);
  const [betslip, setBetslip] = React.useState<Betslip | null>(null);
  const [stake, setStake] = React.useState(2000);
  const [bookmaker, setBookmaker] = React.useState("sportybet");
  const [days, setDays] = React.useState(3);
  const [minEdge, setMinEdge] = React.useState(3);
  const [betslipLoading, setBetslipLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Persist the in-progress betslip selections across navigation —
  // same pattern as the accumulator page (localStorage).
  const PICKS_STORAGE_KEY = "oddly_betting_agent_picks";
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(PICKS_STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        if (Array.isArray(saved)) setSelectedPicks(saved);
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => {
    try {
      localStorage.setItem(PICKS_STORAGE_KEY, JSON.stringify(selectedPicks));
    } catch {}
  }, [selectedPicks]);
  const [activeTab, setActiveTab] = React.useState<"find" | "betslip">("find");

  // Auth headers — both agent endpoints require a Supabase access token
  const authHeaders = React.useCallback(
    () => ({
      "Content-Type": "application/json",
      ...(session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : {}),
    }),
    [session?.access_token]
  );

  // Fetch recommendations
  const fetchRecommendations = React.useCallback(async () => {
    if (!session?.access_token) {
      setError("Please sign in to use the betting agent.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/betting-agent/recommendations", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ days, minEdge: minEdge / 100, limit: 50, bookmaker }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      setRecommendations(Array.isArray(data.data) ? data.data : []);
      setHasFetched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch recommendations");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, days, minEdge, bookmaker, session?.access_token]);

  // Auto-scan on first load
  React.useEffect(() => {
    if (session?.access_token && !hasFetched && !loading) {
      fetchRecommendations();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.access_token]);

  // Toggle pick selection
  const togglePick = (rec: Recommendation) => {
    const existing = selectedPicks.find(
      (p) => p.fixtureId === rec.fixtureId && p.market === rec.market && p.selection === rec.selection
    );

    if (existing) {
      setSelectedPicks((prev) =>
        prev.filter(
          (p) => !(p.fixtureId === rec.fixtureId && p.market === rec.market && p.selection === rec.selection)
        )
      );
    } else {
      if (selectedPicks.length >= 10) return;
      setSelectedPicks((prev) => [
        ...prev,
        {
          fixtureId: rec.fixtureId,
          match: rec.match,
          market: rec.market,
          selection: rec.selection,
          odds: rec.bookmakerOdds,
          modelProbability: rec.modelProbability,
          edge: rec.edge,
          tier: rec.tier,
          reasoning: rec.reasoning,
        },
      ]);
    }
  };

  // Build betslip
  const buildBetslip = async () => {
    if (selectedPicks.length === 0) return;
    if (!session?.access_token) {
      setError("Please sign in to build a betslip.");
      return;
    }
    setBetslipLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/betting-agent/betslip", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ selections: selectedPicks, stake, bookmaker }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      setBetslip(data.data);
      setActiveTab("betslip");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to build betslip");
    } finally {
      setBetslipLoading(false);
    }
  };

  // Format currency
  const formatNaira = (amount: number) =>
    new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amount);

  return (
    <div className="min-h-screen space-y-[20px]">
      {/* Header */}
      <PageHeader
        title="AI Betting Agent"
        description="Find value • Build betslip • Get booking code"
        action={
          <div
            className="flex gap-[4px] bg-gray-100 rounded-[10px] p-[4px]"
            role="tablist"
            aria-label="Betting agent sections"
          >
            {[
              { id: "find" as const, label: "Find Value", icon: "ri-search-line" },
              { id: "betslip" as const, label: "Betslip", icon: "ri-file-list-3-line", badge: selectedPicks.length },
            ].map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-[6px] px-[12px] py-[6px] rounded-[8px] text-[12px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 ${
                  activeTab === tab.id
                    ? "bg-white text-[#0A0F1C] shadow-[0_1px_4px_rgba(0,0,0,0.06)]"
                    : "text-gray-500 hover:text-gray-700"
                }`}
              >
                <i className={tab.icon} />
                {tab.label}
                {tab.badge ? (
                  <span className="ml-[2px] bg-[#1B2A4A] text-white text-[10px] font-bold px-[6px] py-[1px] rounded-full">
                    {tab.badge}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        }
      />

      {/* Error Banner */}
      {error && (
        <div className="p-[12px] bg-red-50 border border-red-200 rounded-[10px] text-red-600 text-[13px] flex items-center gap-[8px]" role="alert">
          <i className="ri-error-warning-line" />
          {error}
          {activeTab === "find" && (
            <button
              onClick={fetchRecommendations}
              className="ml-[8px] px-[8px] py-[2px] rounded-[6px] bg-red-100 hover:bg-red-200 text-red-600 text-[11px] font-semibold transition-colors"
            >
              Retry
            </button>
          )}
          <button
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="ml-auto text-red-400 hover:text-red-600"
          >
            <i className="ri-close-line" />
          </button>
        </div>
      )}

      {/* ═══ FIND VALUE TAB ═══ */}
      {activeTab === "find" && (
        <div className="space-y-[16px]">
          {/* Controls */}
          <Card padding="md">
            <div className="flex flex-wrap items-end gap-[16px]">
              <div>
                <label className="block text-[10px] text-gray-400 uppercase tracking-wider mb-[6px]">Days ahead</label>
                <select
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  aria-label="Days ahead"
                  className="bg-white border border-gray-200 rounded-[8px] px-[10px] py-[8px] text-[13px] text-gray-700 focus:border-[#1B2A4A] outline-none"
                >
                  {[1, 2, 3, 5, 7].map((d) => (
                    <option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-gray-400 uppercase tracking-wider mb-[6px]">Min edge</label>
                <select
                  value={minEdge}
                  onChange={(e) => setMinEdge(Number(e.target.value))}
                  aria-label="Minimum edge"
                  className="bg-white border border-gray-200 rounded-[8px] px-[10px] py-[8px] text-[13px] text-gray-700 focus:border-[#1B2A4A] outline-none"
                >
                  {[1, 2, 3, 5, 7, 10].map((e) => (
                    <option key={e} value={e}>{e}%+</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-gray-400 uppercase tracking-wider mb-[6px]">Bookmaker</label>
                <select
                  value={bookmaker}
                  onChange={(e) => setBookmaker(e.target.value)}
                  aria-label="Bookmaker"
                  className="bg-white border border-gray-200 rounded-[8px] px-[10px] py-[8px] text-[13px] text-gray-700 focus:border-[#1B2A4A] outline-none"
                >
                  {BOOKMAKERS.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <Button
                onClick={fetchRecommendations}
                disabled={loading}
                loading={loading}
                icon={loading ? undefined : "ri-search-line"}
              >
                {loading ? "Scanning..." : "Find Value"}
              </Button>
            </div>
          </Card>

          {/* Loading skeleton */}
          {loading && recommendations.length === 0 && (
            <div className="space-y-[10px]" aria-label="Loading recommendations">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="p-[16px] rounded-[14px] border border-gray-100 bg-white animate-pulse"
                >
                  <div className="h-[12px] w-32 bg-gray-100 rounded mb-[8px]" />
                  <div className="h-[16px] w-48 bg-gray-100 rounded mb-[12px]" />
                  <div className="h-[12px] w-64 bg-gray-50 rounded" />
                </div>
              ))}
            </div>
          )}

          {/* Results */}
          {recommendations.length > 0 && (
            <div className="space-y-[16px]">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-gray-500">
                  Found {recommendations.length} value picks
                </h2>
                {selectedPicks.length > 0 && (
                  <Button
                    onClick={buildBetslip}
                    disabled={betslipLoading}
                    loading={betslipLoading}
                    size="sm"
                  >
                    {betslipLoading ? "Building..." : `Build Betslip (${selectedPicks.length} picks)`}
                  </Button>
                )}
              </div>

              <div className="space-y-[10px]">
                {recommendations.map((rec, i) => {
                  const isSelected = selectedPicks.some(
                    (p) =>
                      p.fixtureId === rec.fixtureId &&
                      p.market === rec.market &&
                      p.selection === rec.selection
                  );
                  return (
                    <div
                      key={`${rec.fixtureId}-${rec.market}-${rec.selection}-${i}`}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => togglePick(rec)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          togglePick(rec);
                        }
                      }}
                      className={`p-[16px] rounded-[14px] border bg-white cursor-pointer transition-all hover:border-gray-200 hover:shadow-[0_2px_12px_rgba(0,0,0,0.04)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 ${
                        isSelected
                          ? "border-[#1B2A4A]/40 ring-1 ring-[#1B2A4A]/20"
                          : "border-gray-100"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-[16px]">
                        <div className="flex-1 min-w-0">
                          {/* Match & League */}
                          <div className="flex items-center gap-[8px] mb-[6px]">
                            <span className="text-[11px] text-gray-400">{rec.league}</span>
                            <span className="text-gray-300">•</span>
                            <span className="text-[11px] text-gray-400">{rec.kickoffLocal}</span>
                          </div>
                          <div className="font-semibold text-[14px] text-[#0A0F1C] truncate">{rec.match}</div>

                          {/* Market & Selection */}
                          <div className="flex items-center gap-[8px] mt-[8px] flex-wrap">
                            <span className="text-[11px] bg-gray-100 rounded-[6px] px-[8px] py-[2px] text-gray-500">
                              {rec.market}
                            </span>
                            <span className="text-[11px] bg-gray-100 rounded-[6px] px-[8px] py-[2px] text-gray-700 font-medium">
                              {rec.selection}
                            </span>
                            <span className={`text-[10px] font-bold px-[8px] py-[2px] rounded-full border ${TIER_COLORS[rec.tier] || TIER_COLORS.WATCH}`}>
                              {rec.tier}
                            </span>
                          </div>

                          {/* Reasoning */}
                          <p className="text-[12px] text-gray-400 mt-[8px] line-clamp-2">{rec.reasoning}</p>
                        </div>

                        {/* Stats */}
                        <div className="flex flex-col items-end gap-[2px] min-w-[120px]">
                          <div className="text-[18px] font-bold text-[#1B2A4A]">
                            {rec.bookmakerOdds.toFixed(2)}
                          </div>
                          <div className="text-[10px] text-emerald-600 font-semibold">
                            +{rec.edge.toFixed(1)}% edge
                          </div>
                          <div className="text-[10px] text-gray-400">
                            Model: {rec.modelProbability.toFixed(1)}%
                          </div>
                          <div className="text-[10px] text-gray-300">
                            Market: {rec.impliedProbability.toFixed(1)}%
                          </div>
                        </div>

                        {/* Selection indicator */}
                        <div
                          className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-none transition-all ${
                            isSelected
                              ? "border-[#1B2A4A] bg-[#1B2A4A]"
                              : "border-gray-300"
                          }`}
                        >
                          {isSelected && <i className="ri-check-line text-white text-xs" />}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Empty State */}
          {!loading && recommendations.length === 0 && (
            <EmptyState
              icon="ri-search-line"
              title={hasFetched ? "No value picks found" : "Find Today's Value"}
              description={
                hasFetched
                  ? "No recommendations matched your filters. Try widening the date range or lowering the minimum edge."
                  : 'Click "Find Value" to scan upcoming matches and compare our model probabilities against bookmaker odds to find genuine betting edges.'
              }
              action={
                hasFetched ? (
                  <Button variant="secondary" size="sm" onClick={fetchRecommendations}>
                    Scan Again
                  </Button>
                ) : undefined
              }
            />
          )}
        </div>
      )}

      {/* ═══ BETSLIP TAB ═══ */}
      {activeTab === "betslip" && (
        <div className="space-y-[16px]">
          {!betslip ? (
            <div>
              {/* Selected Picks */}
              <h2 className="text-[14px] font-semibold text-gray-500 mb-[12px]">
                Your Picks ({selectedPicks.length}/10)
              </h2>

              {selectedPicks.length === 0 ? (
                <EmptyState
                  icon="ri-file-list-3-line"
                  title="No picks selected"
                  description='Go to "Find Value" and tap on picks to add them to your betslip.'
                />
              ) : (
                <div className="space-y-[16px]">
                  {/* Stake & Bookmaker */}
                  <Card padding="md">
                    <div className="flex flex-wrap items-end gap-[16px]">
                      <div>
                        <label className="block text-[10px] text-gray-400 uppercase tracking-wider mb-[6px]">Stake (₦)</label>
                        <input
                          type="number"
                          value={stake}
                          onChange={(e) => setStake(Number(e.target.value))}
                          min={100}
                          max={100000}
                          step={100}
                          aria-label="Stake in Naira"
                          className="w-32 bg-white border border-gray-200 rounded-[8px] px-[10px] py-[8px] text-[13px] text-gray-700 focus:border-[#1B2A4A] outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-gray-400 uppercase tracking-wider mb-[6px]">Bookmaker</label>
                        <select
                          value={bookmaker}
                          onChange={(e) => setBookmaker(e.target.value)}
                          aria-label="Bookmaker"
                          className="bg-white border border-gray-200 rounded-[8px] px-[10px] py-[8px] text-[13px] text-gray-700 focus:border-[#1B2A4A] outline-none"
                        >
                          {BOOKMAKERS.map((b) => (
                            <option key={b.id} value={b.id}>{b.name}</option>
                          ))}
                        </select>
                      </div>
                      <Button
                        onClick={buildBetslip}
                        disabled={betslipLoading}
                        loading={betslipLoading}
                      >
                        {betslipLoading ? "Building..." : "Build Betslip"}
                      </Button>
                    </div>
                  </Card>

                  {/* Picks List */}
                  <div className="space-y-[8px]">
                    {selectedPicks.map((pick, i) => (
                      <div
                        key={`${pick.fixtureId}-${i}`}
                        className="p-[12px] bg-white border border-gray-100 rounded-[10px] flex items-center justify-between hover:border-gray-200 transition-colors"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium text-[#0A0F1C] truncate">{pick.match}</div>
                          <div className="text-[11px] text-gray-400 mt-[2px]">
                            {pick.market} • {pick.selection} • {pick.tier}
                          </div>
                        </div>
                        <div className="flex items-center gap-[12px]">
                          <div className="text-right">
                            <div className="text-[13px] font-bold text-[#1B2A4A]">{pick.odds.toFixed(2)}</div>
                            <div className="text-[10px] text-emerald-600">+{pick.edge.toFixed(1)}%</div>
                          </div>
                          <button
                            onClick={() =>
                              setSelectedPicks((prev) =>
                                prev.filter(
                                  (_, j) =>
                                    !(j === i)
                                )
                              )
                            }
                            aria-label={`Remove ${pick.match} pick`}
                            className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 hover:text-red-500 hover:bg-red-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60"
                          >
                            <i className="ri-close-line text-xs" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Quick Summary */}
                  <Card padding="md">
                    <div className="grid grid-cols-3 gap-[16px] text-center">
                      <div>
                        <div className="text-[18px] font-bold text-[#0A0F1C]">
                          {selectedPicks.reduce((acc, p) => acc * p.odds, 1).toFixed(2)}
                        </div>
                        <div className="text-[10px] text-gray-400">Combined Odds</div>
                      </div>
                      <div>
                        <div className="text-[18px] font-bold text-[#1B2A4A]">
                          {formatNaira(stake * selectedPicks.reduce((acc, p) => acc * p.odds, 1))}
                        </div>
                        <div className="text-[10px] text-gray-400">Potential Return</div>
                      </div>
                      <div>
                        <div className="text-[18px] font-bold text-emerald-600">
                          {formatNaira(
                            stake * selectedPicks.reduce((acc, p) => acc * p.odds, 1) - stake
                          )}
                        </div>
                        <div className="text-[10px] text-gray-400">Profit</div>
                      </div>
                    </div>
                  </Card>
                </div>
              )}
            </div>
          ) : (
            /* Betslip Result */
            <div className="space-y-[16px]">
              <div className="flex items-center justify-between">
                <h2 className="text-[18px] font-bold text-[#0A0F1C]">Your Betslip</h2>
                <button
                  onClick={() => setBetslip(null)}
                  className="text-[12px] text-gray-400 hover:text-gray-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 rounded px-[4px]"
                >
                  Edit selections
                </button>
              </div>

              {/* Status Banner */}
              <div
                className={`p-[16px] rounded-[14px] border ${
                  betslip.risk.approved
                    ? "bg-green-50 border-green-200"
                    : "bg-red-50 border-red-200"
                }`}
              >
                <div className="flex items-center gap-[8px]">
                  <i
                    className={`text-[20px] ${
                      betslip.risk.approved
                        ? "ri-checkbox-circle-line text-green-600"
                        : "ri-close-circle-line text-red-600"
                    }`}
                  />
                  <div>
                    <div className={`font-semibold text-[13px] ${betslip.risk.approved ? "text-green-700" : "text-red-700"}`}>
                      {betslip.risk.approved ? "Ready to Place" : "Blocked — Review Required"}
                    </div>
                    <div className="text-[11px] text-gray-400">
                      Risk Score: {betslip.risk.riskScore}/100
                    </div>
                  </div>
                </div>
              </div>

              {/* Selections */}
              <div className="space-y-[8px]">
                {betslip.selections.map((sel, i) => (
                  <div
                    key={i}
                    className="p-[12px] bg-white border border-gray-100 rounded-[10px]"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-medium text-[#0A0F1C] truncate">{sel.match}</div>
                        <div className="text-[11px] text-gray-400 mt-[2px]">{sel.market} • {sel.selection}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-[13px] font-bold text-[#1B2A4A]">{sel.odds.toFixed(2)}</div>
                        <div className="text-[10px] text-emerald-600">+{sel.edge.toFixed(1)}%</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Summary */}
              <Card padding="md">
                <div className="grid grid-cols-2 gap-[16px]">
                  <div className="space-y-[8px]">
                    <div className="flex justify-between text-[12px]">
                      <span className="text-gray-400">Legs</span>
                      <span className="text-[#0A0F1C] font-medium">{betslip.summary.totalLegs}</span>
                    </div>
                    <div className="flex justify-between text-[12px]">
                      <span className="text-gray-400">Combined Odds</span>
                      <span className="text-[#0A0F1C] font-bold">{betslip.summary.combinedOdds}</span>
                    </div>
                    <div className="flex justify-between text-[12px]">
                      <span className="text-gray-400">Stake</span>
                      <span className="text-[#0A0F1C] font-medium">{formatNaira(betslip.summary.stake)}</span>
                    </div>
                  </div>
                  <div className="space-y-[8px]">
                    <div className="flex justify-between text-[12px]">
                      <span className="text-gray-400">Potential Return</span>
                      <span className="text-[#1B2A4A] font-bold">{formatNaira(betslip.summary.potentialReturn)}</span>
                    </div>
                    <div className="flex justify-between text-[12px]">
                      <span className="text-gray-400">Profit</span>
                      <span className="text-emerald-600 font-bold">{formatNaira(betslip.summary.profit)}</span>
                    </div>
                    <div className="flex justify-between text-[12px]">
                      <span className="text-gray-400">Avg Edge</span>
                      <span className="text-emerald-600">+{betslip.summary.avgEdge}%</span>
                    </div>
                  </div>
                </div>
              </Card>

              {/* Risk Warnings */}
              {betslip.risk.risks.length > 0 && (
                <div className="space-y-[6px]">
                  {betslip.risk.risks.map((risk, i) => (
                    <div
                      key={i}
                      className={`p-[8px] rounded-[8px] text-[12px] ${
                        risk.level === "BLOCK"
                          ? "bg-red-50 text-red-600"
                          : risk.level === "WARNING"
                          ? "bg-amber-50 text-amber-600"
                          : "bg-blue-50 text-blue-600"
                      }`}
                    >
                      {risk.level}: {risk.message}
                    </div>
                  ))}
                </div>
              )}

              {/* Warnings */}
              {betslip.warnings.length > 0 && (
                <div className="space-y-[6px]">
                  {betslip.warnings.map((w, i) => (
                    <div key={i} className="p-[8px] rounded-[8px] text-[12px] bg-amber-50 text-amber-600 flex items-start gap-[6px]">
                      <i className="ri-error-warning-line mt-[1px] flex-none" />
                      {w}
                    </div>
                  ))}
                </div>
              )}

              {/* Instructions */}
              <Card padding="md">
                <h3 className="text-[14px] font-semibold text-[#0A0F1C] mb-[10px]">Next Steps</h3>
                <ol className="space-y-[8px] text-[12px] text-gray-500">
                  <li className="flex items-start gap-[8px]">
                    <span className="text-[#1B2A4A] font-bold">1.</span>
                    {betslip.instructions}
                  </li>
                  <li className="flex items-start gap-[8px]">
                    <span className="text-[#1B2A4A] font-bold">2.</span>
                    Add each selection with the exact odds shown above.
                  </li>
                  <li className="flex items-start gap-[8px]">
                    <span className="text-[#1B2A4A] font-bold">3.</span>
                    Enter your stake and review the betslip before placing.
                  </li>
                  <li className="flex items-start gap-[8px]">
                    <span className="text-[#1B2A4A] font-bold">4.</span>
                    Only place bets you are comfortable with. Never bet more than you can afford to lose.
                  </li>
                </ol>
              </Card>

              {/* Disclaimer */}
              <p className="text-[10px] text-gray-400 text-center">
                This is an AI recommendation, not financial advice. Past performance does not guarantee future results. Bet responsibly.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
