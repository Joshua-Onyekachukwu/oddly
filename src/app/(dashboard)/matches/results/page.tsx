"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { MatchDetailDrawer } from "@/components/matches/MatchDetailDrawer";
import { ResponsiveGrid, FilterBar, SkeletonGrid } from "@/components/ui/DesignSystem";
import { PageHeader } from "@/components/ui";
import { TeamLogo } from "@/components/TeamLogo";

type DateFilter = "today" | "week" | "month" | "all";

interface Fixture {
  id: string;
  kickoff_time: string;
  status: string;
  home_score: number | null;
  away_score: number | null;
  home_team_name?: string;
  away_team_name?: string;
  home_team_logo?: string | null;
  away_team_logo?: string | null;
  league_logo?: string | null;
  league_name?: string;
  predictions?: Array<{
    market: string;
    selection: string;
    model_probability: number;
    result?: string | null;
  }>;
}

const PAGE_SIZE = 20;

const MARKET_LABELS: Record<string, string> = {
  "1x2": "1X2", "over_under": "O/U", "ou": "O/U", "btts": "BTTS",
  "double_chance": "DC", "dnb": "DNB", "correct_score": "CS",
  "homegoals": "HomeGoals", "awaygoals": "AwayGoals",
  "homecleansheet": "Home CS", "awaycleansheet": "Away CS",
  "homewintonil": "Home WTN", "awaywintonil": "Away WTN",
};

function marketLabel(market: string): string {
  const key = (market || "").toLowerCase();
  return MARKET_LABELS[key] || market || "?";
}

function selectionLabel(sel: string): string {
  const s = (sel || "").toLowerCase();
  if (s === "home" || s === "1") return "Home";
  if (s === "away" || s === "2") return "Away";
  if (s === "draw" || s === "x") return "Draw";
  if (s === "yes" || s === "over" || s === "under") return s[0].toUpperCase() + s.slice(1);
  return sel || "?";
}

const DATE_FILTERS: { key: DateFilter; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "all", label: "All" },
];

function getDateRange(filter: DateFilter): { from: string; to: string } | null {
  const now = new Date();
  const today = now.toISOString().split("T")[0];
  switch (filter) {
    case "today":
      return { from: `${today}T00:00:00Z`, to: `${today}T23:59:59Z` };
    case "week": {
      const end = new Date(now);
      end.setDate(end.getDate() - 7);
      return { from: `${end.toISOString().split("T")[0]}T00:00:00Z`, to: `${today}T23:59:59Z` };
    }
    case "month": {
      const end = new Date(now);
      end.setMonth(end.getMonth() - 1);
      return { from: `${end.toISOString().split("T")[0]}T00:00:00Z`, to: `${today}T23:59:59Z` };
    }
    case "all":
      return null;
  }
}

// ─── Result Card (extends MatchCard pattern with result indicator) ────────

function ResultCard({ fixture, onClick }: { fixture: Fixture; onClick: () => void }) {
  const hg = fixture.home_score ?? 0;
  const ag = fixture.away_score ?? 0;
  const total = hg + ag;
  const actualResult = hg > ag ? "Home" : hg < ag ? "Away" : "Draw";

  return (
    <div
      onClick={onClick}
      role="button"
      tabIndex={0}
      aria-label={`${fixture.home_team_name || "Home"} ${hg} - ${ag} ${fixture.away_team_name || "Away"}`}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
      className="bg-white rounded-[14px] border border-gray-100 hover:border-gray-200 hover:shadow-[0_4px_20px_rgba(0,0,0,0.04)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] transition-all duration-300 cursor-pointer group overflow-hidden"
    >
      {/* Header */}
      <div className="px-[14px] pt-[12px] pb-[8px] flex items-center justify-between">
        <div className="flex items-center gap-[6px] min-w-0">
          {fixture.league_logo ? (
            <img src={fixture.league_logo} alt="" className="w-[14px] h-[14px] object-contain flex-none" onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }} />
          ) : (
            <div className="w-[14px] h-[14px] bg-gray-200 rounded-[3px] flex-none" />
          )}
          <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider truncate">
            {fixture.league_name || "Unknown"}
          </span>
        </div>
        <span className="text-[10px] font-semibold text-gray-400 bg-gray-50 px-[6px] py-[2px] rounded">FT</span>
      </div>

      {/* Teams + Score */}
      <div className="px-[14px] py-[8px]">
        <div className="flex items-center gap-[10px]">
          <div className="flex items-center gap-[8px] flex-1 min-w-0">
            <TeamLogo logoUrl={fixture.home_team_logo} name={fixture.home_team_name || "H"} size={28} />
            <span className={`text-[13px] font-semibold truncate ${actualResult === "Home" ? "text-[#0A0F1C]" : "text-gray-500"}`}>
              {fixture.home_team_name || "Home"}
            </span>
          </div>
          <div className="flex-none px-[8px] text-center">
            <span className="font-display text-[18px] font-bold text-[#0A0F1C]">
              {hg} - {ag}
            </span>
          </div>
          <div className="flex items-center gap-[8px] flex-1 min-w-0 justify-end">
            <span className={`text-[13px] font-semibold truncate text-right ${actualResult === "Away" ? "text-[#0A0F1C]" : "text-gray-500"}`}>
              {fixture.away_team_name || "Away"}
            </span>
            <TeamLogo logoUrl={fixture.away_team_logo} name={fixture.away_team_name || "A"} size={28} />
          </div>
        </div>
      </div>

      {/* Top market predictions (all markets, settled results) */}
      <div className="px-[14px] pb-[12px] pt-[4px] border-t border-gray-50">
        {(() => {
          const settled = (fixture.predictions || [])
            .filter((p) => p.result === "correct" || p.result === "wrong")
            .sort((a, b) => b.model_probability - a.model_probability)
            .slice(0, 3);
          const pending = (fixture.predictions || []).filter(
            (p) => p.result !== "correct" && p.result !== "wrong"
          );
          const display = settled.length > 0 ? settled : pending.slice(0, 3);
          if (display.length === 0) {
            return (
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-gray-300">No predictions</span>
                <span className="text-[9px] font-medium text-gray-400">{total} goals</span>
              </div>
            );
          }
          return (
            <div className="space-y-[4px]">
              {display.map((p, i) => {
                const hit = p.result === "correct" ? true : p.result === "wrong" ? false : null;
                return (
                  <div key={i} className="flex items-center justify-between gap-[6px]">
                    <span className="text-[10px] font-medium text-gray-500 truncate">
                      {marketLabel(p.market)} · {selectionLabel(p.selection)}
                    </span>
                    <span className="flex items-center gap-[5px] flex-none">
                      <span className="text-[10px] font-semibold text-[#0A0F1C] font-mono-data">
                        {Math.round(p.model_probability * 100)}%
                      </span>
                      {hit !== null && (
                        <span
                          className={`text-[9px] font-semibold px-[4px] py-[1px] rounded ${
                            hit ? "bg-green-50 text-green-600" : "bg-red-50 text-red-500"
                          }`}
                        >
                          {hit ? "✓" : "✗"}
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

// ─── Main Page ───────────────────────────────────────────────────────────

export default function ResultsPage() {
  const [dateFilter, setDateFilter] = useState<DateFilter>("week");
  const [searchQuery, setSearchQuery] = useState("");
  const [leagueFilter, setLeagueFilter] = useState<string>("all");
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedFixture, setSelectedFixture] = useState<string | null>(null);

  const fetchFixtures = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const supabase = createClient();
      let query = supabase
        .from("fixtures")
        .select(
          `*, leagues (name, country, logo), home_team:teams!fixtures_home_team_id_fkey(canonical_name, logo), away_team:teams!fixtures_away_team_id_fkey(canonical_name, logo), predictions (market, selection, model_probability, result, confidence_lower, confidence_upper)`
        )
        .eq("status", "finished")
        .not("home_score", "is", null)
        .order("kickoff_time", { ascending: false });

      const range = getDateRange(dateFilter);
      if (range) {
        query = query.gte("kickoff_time", range.from).lte("kickoff_time", range.to);
      }

      const { data, error: fetchError } = await query.limit(200);
      if (fetchError) throw fetchError;

      setFixtures(
        (data || []).map((f: any) => ({
          ...f,
          home_team_name: f.home_team?.canonical_name || "TBD",
          away_team_name: f.away_team?.canonical_name || "TBD",
          home_team_logo: f.home_team?.logo || null,
          away_team_logo: f.away_team?.logo || null,
          league_logo: f.leagues?.logo || null,
          league_name: f.leagues?.name || "Unknown",
        }))
      );
    } catch (err: any) {
      setError("Unable to load results. The data service may be temporarily unavailable.");
    } finally {
      setLoading(false);
    }
  }, [dateFilter]);

  useEffect(() => { fetchFixtures(); }, [fetchFixtures]);
  useEffect(() => { setCurrentPage(1); }, [dateFilter, searchQuery, leagueFilter]);

  const leagues = useMemo(() => [...new Set(fixtures.map((f) => f.league_name).filter(Boolean))].sort(), [fixtures]);

  const filtered = useMemo(() => {
    let result = [...fixtures];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((f) => f.home_team_name?.toLowerCase().includes(q) || f.away_team_name?.toLowerCase().includes(q) || f.league_name?.toLowerCase().includes(q));
    }
    if (leagueFilter !== "all") result = result.filter((f) => f.league_name === leagueFilter);
    return result;
  }, [fixtures, searchQuery, leagueFilter]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paginated = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  return (
    <div>
      <PageHeader title="Match Results" description="Completed fixtures and prediction accuracy tracking." />

      <FilterBar
        dateFilters={DATE_FILTERS}
        activeDateFilter={dateFilter}
        onDateFilterChange={(k) => setDateFilter(k as DateFilter)}
        searchPlaceholder="Search teams or leagues..."
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        matchCount={filtered.length}
        leagueFilter={
          <select value={leagueFilter} onChange={(e) => setLeagueFilter(e.target.value)} className="h-[34px] rounded-[10px] border border-gray-100 bg-gray-50 px-[10px] text-[12px] text-gray-500 focus:outline-none focus:ring-1 focus:ring-[#1B2A4A]/20 appearance-none cursor-pointer min-w-[120px]">
            <option value="all">All Leagues</option>
            {leagues.map((lg) => <option key={lg} value={lg}>{lg}</option>)}
          </select>
        }
      />

      {loading && <SkeletonGrid count={8} />}

      {!loading && error && (
        <div className="text-center py-[60px]">
          <div className="inline-flex items-center justify-center w-[56px] h-[56px] rounded-[14px] bg-red-50 mb-[16px]">
            <i className="ri-error-warning-line text-[24px] text-red-300" />
          </div>
          <h3 className="font-display text-[16px] font-semibold text-[#0A0F1C] mb-[4px]">
            Unable to load results
          </h3>
          <p className="text-[13px] text-gray-400 mb-[16px]">{error}</p>
          <button
            onClick={fetchFixtures}
            className="px-[16px] py-[8px] rounded-[10px] bg-[#1B2A4A] text-white text-[12px] font-semibold hover:opacity-90 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <div className="text-center py-[60px]">
          <div className="inline-flex items-center justify-center w-[56px] h-[56px] rounded-[14px] bg-gray-50 mb-[16px]">
            <i className="ri-calendar-check-line text-[24px] text-gray-200" />
          </div>
          <h3 className="font-display text-[16px] font-semibold text-[#0A0F1C] mb-[4px]">No results found</h3>
          <p className="text-[13px] text-gray-400">
            {searchQuery
              ? `No results for "${searchQuery}". Try a different search.`
              : leagueFilter !== "all"
              ? `No finished matches in ${leagueFilter} for this period.`
              : "Try a different date range."}
          </p>
        </div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <>
          <ResponsiveGrid>
            {paginated.map((fixture) => (
              <ResultCard key={fixture.id} fixture={fixture} onClick={() => setSelectedFixture(fixture.id)} />
            ))}
          </ResponsiveGrid>

          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-[4px] mt-[24px]">
              <button onClick={() => setCurrentPage(currentPage - 1)} disabled={currentPage === 1} aria-label="Previous page" className="w-[32px] h-[32px] rounded-[8px] flex items-center justify-center text-[13px] font-medium text-gray-500 hover:bg-gray-100 disabled:opacity-30 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">←</button>
              {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => i + 1).map((page) => (
                <button key={page} onClick={() => setCurrentPage(page)} aria-label={`Page ${page}`} aria-current={page === currentPage ? "page" : undefined} className={`w-[32px] h-[32px] rounded-[8px] flex items-center justify-center text-[12px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${page === currentPage ? "bg-[#1B2A4A] text-white shadow-sm" : "text-gray-500 hover:bg-gray-100"}`}>
                  {page}
                </button>
              ))}
              <button onClick={() => setCurrentPage(currentPage + 1)} disabled={currentPage === totalPages} aria-label="Next page" className="w-[32px] h-[32px] rounded-[8px] flex items-center justify-center text-[13px] font-medium text-gray-500 hover:bg-gray-100 disabled:opacity-30 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">→</button>
            </div>
          )}

          <div className="text-center mt-[16px] text-[11px] text-gray-300">
            Showing {(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, filtered.length)} of {filtered.length} results
          </div>
        </>
      )}

      {selectedFixture && <MatchDetailDrawer fixtureId={selectedFixture} onClose={() => setSelectedFixture(null)} />}
    </div>
  );
}
