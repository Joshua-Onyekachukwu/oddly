import type { Metadata } from "next";
import Link from "next/link";
import {
  getLocksStats,
  type LocksStatsResponse,
  type LocksTier,
} from "@/lib/locks-stats";
import {
  getPublicQualifiedPicks,
  type PublicQualifiedPicksResult,
} from "@/lib/predictions/qualified-picks-public";
import { EmptyState } from "@/components/ui/EmptyState";
import { RetryButton } from "../track-record/retry-button";

export const metadata: Metadata = {
  title: "Locks & Edges",
  description:
    "The only ODDLY pick tiers that survived live settled validation — real hit rates, real sample sizes, no cherry-picking. See which qualified tiers are live-verified and today's qualifying picks.",
};

// Revalidate the page at most once per hour; the underlying stats are
// also CDN-cached via /api/v1/locks-stats.
export const revalidate = 3600;

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function fmtKickoff(iso: string | null): string {
  if (!iso) return "Time TBD";
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  })} · ${d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function hitRateColor(rate: number | null): string {
  if (rate === null) return "text-gray-300";
  if (rate >= 80) return "text-[#16a34a]";
  if (rate >= 65) return "text-[#65a30d]";
  return "text-[#d97706]";
}

function statusPill(status: LocksTier["status"]): {
  label: string;
  className: string;
} {
  switch (status) {
    case "live":
      return {
        label: "Live-validated",
        className: "bg-[#BFFF00]/20 text-[#3f6212] border-[#BFFF00]/60",
      };
    case "backtest":
      return {
        label: "Backtest only",
        className: "bg-gray-100 text-gray-500 border-gray-200",
      };
    case "suspended":
      return {
        label: "Suspended",
        className: "bg-red-50 text-red-600 border-red-100",
      };
  }
}

function TierCard({ tier }: { tier: LocksTier }) {
  const pill = statusPill(tier.status);
  const live = tier.status === "live";
  return (
    <div
      className={`bg-white rounded-[1.25rem] p-[20px] md:p-[24px] border ${
        live ? "border-[#BFFF00]/50" : "border-gray-100"
      }`}
    >
      <div className="flex items-start justify-between gap-[12px] mb-[14px]">
        <div className="flex items-center gap-[10px]">
          <span className="inline-flex items-center justify-center w-[34px] h-[34px] rounded-[10px] bg-[#0A0F1C] text-[#BFFF00] font-mono-data text-[13px] font-bold">
            {tier.tier}
          </span>
          <div>
            <h3 className="font-display font-bold text-[15px] text-[#0A0F1C] leading-tight">
              {tier.label}
            </h3>
            <p className="text-[11px] text-gray-400 font-mono-data mt-[2px]">
              {tier.market}|{tier.selection}
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center px-[10px] py-[4px] rounded-full border text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap ${pill.className}`}
        >
          {pill.label}
        </span>
      </div>

      <p className="text-[12px] text-gray-500 !leading-[1.6] mb-[16px]">
        {tier.rule} · gate at calibrated ≥ {Math.round(tier.threshold * 100)}%
      </p>

      {live ? (
        <div className="flex items-end justify-between gap-[12px]">
          <div>
            <p
              className={`font-mono-data text-[34px] font-bold tabular-nums leading-none ${hitRateColor(
                tier.atGate.hitRate
              )}`}
            >
              {tier.atGate.hitRate !== null ? `${tier.atGate.hitRate}%` : "—"}
            </p>
            <p className="text-[11px] text-gray-400 mt-[6px]">
              live hit rate
              {tier.atGate.settled > 0 && (
                <>
                  {" "}
                  · {tier.atGate.hits}/{tier.atGate.settled} settled
                </>
              )}
            </p>
          </div>
          <div className="text-right">
            <p className="font-mono-data text-[15px] font-semibold text-[#0A0F1C] tabular-nums">
              n={tier.atGate.settled}
            </p>
            <p className="text-[10px] text-gray-400 mt-[2px]">
              {tier.atGate.sufficient
                ? `min sample ${"≥"}30 met`
                : `below min sample of 30`}
            </p>
          </div>
        </div>
      ) : (
        <div>
          <p className="text-[13px] font-semibold text-[#0A0F1C]">
            {tier.historicalHitRate}
          </p>
          {tier.note && (
            <p className="text-[11px] text-gray-400 !leading-[1.6] mt-[8px]">
              {tier.note}
            </p>
          )}
        </div>
      )}

      {live && tier.note && (
        <p className="text-[11px] text-gray-400 !leading-[1.6] mt-[14px] pt-[14px] border-t border-gray-50">
          {tier.note}
        </p>
      )}
    </div>
  );
}

export default async function LocksPage() {
  let stats: LocksStatsResponse | null = null;
  let statsError: string | null = null;
  try {
    stats = await getLocksStats();
  } catch (e) {
    statsError = e instanceof Error ? e.message : "Failed to load tier stats";
  }

  // Today's qualified picks are best-effort — the stats page stands on
  // its own if the candidate pipeline is unavailable.
  let picks: PublicQualifiedPicksResult | null = null;
  try {
    picks = await getPublicQualifiedPicks(72);
  } catch {
    picks = null;
  }

  const liveTiers = stats?.tiers.filter((t) => t.status === "live") ?? [];
  const otherTiers =
    stats?.tiers.filter((t) => t.status !== "live") ?? [];
  const livePicks = picks?.picks.filter((p) => p.tierStatus === "live") ?? [];
  const backtestPicks = picks?.picks.filter((p) => p.tierStatus === "backtest") ?? [];

  return (
    <div className="bg-[#F8FAFC] min-h-screen">
      {/* Hero */}
      <section className="pt-[120px] md:pt-[140px] pb-[48px] md:pb-[64px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] text-center">
          <div className="inline-flex items-center gap-[8px] mb-[16px]">
            <span className="w-[6px] h-[6px] rounded-full bg-[#BFFF00]"></span>
            <span className="text-[11px] font-semibold tracking-[0.15em] uppercase font-display text-[#1B2A4A]">
              Live-verified tiers
            </span>
          </div>
          <h1 className="font-display !text-[32px] md:!text-[44px] lg:!text-[52px] !leading-[1.1] !tracking-[-0.03em] !mb-[16px] text-[#0A0F1C]">
            Locks <span className="text-[#1B2A4A]">&amp; Edges</span>
          </h1>
          <p className="text-[15px] md:text-[17px] text-gray-500 max-w-[640px] mx-auto !leading-[1.75]">
            Most tipsters show you winners. We show you the tiers that
            survived settlement against real results — with the sample
            sizes, the misses, and the tiers we refused to sell you.
          </p>
        </div>
      </section>

      {/* Error state */}
      {statsError && (
        <section className="pb-[80px]">
          <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
            <div className="max-w-[480px] mx-auto text-center py-[48px] bg-white rounded-[14px] border border-gray-100">
              <div className="inline-flex items-center justify-center w-[48px] h-[48px] rounded-[12px] bg-red-50 mb-[12px]">
                <i className="ri-error-warning-line text-[22px] text-red-500"></i>
              </div>
              <h3 className="text-[15px] font-semibold text-[#0A0F1C] mb-[4px]">
                Couldn&apos;t load tier stats
              </h3>
              <p className="text-[13px] text-gray-400 mb-[20px]">{statsError}</p>
              <RetryButton />
            </div>
          </div>
        </section>
      )}

      {stats && (
        <>
          {/* Headline stats */}
          <section className="pb-[48px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-[12px]">
                {[
                  {
                    label: "Best live hit rate",
                    value:
                      stats.totals.bestLiveHitRate !== null
                        ? `${stats.totals.bestLiveHitRate}%`
                        : "—",
                    sub: "across live-validated tiers",
                  },
                  {
                    label: "Settled at the gate",
                    value: stats.totals.liveSettledAtGate.toLocaleString(),
                    sub: `decided picks across ${stats.totals.liveTiers} live tiers`,
                  },
                  {
                    label: "Live-validated tiers",
                    value: String(stats.totals.liveTiers),
                    sub: "Q4–Q10 · the only tiers we sell",
                  },
                  {
                    label: "Measurement window",
                    value: `${stats.window.days} days`,
                    sub: `${fmtDate(stats.window.start)} – ${fmtDate(stats.window.end)}`,
                  },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="bg-white rounded-[14px] p-[18px] border border-gray-100"
                  >
                    <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-[6px]">
                      {s.label}
                    </p>
                    <p className="font-mono-data text-[24px] font-bold text-[#0A0F1C] tabular-nums">
                      {s.value}
                    </p>
                    <p className="text-[11px] text-gray-400 mt-[4px]">{s.sub}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Live tier cards */}
          <section className="pb-[48px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="mb-[20px]">
                <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C]">
                  Live-validated tiers
                </h2>
                <p className="text-[12px] text-gray-400 mt-[2px]">
                  Hit rates below are computed from settled production
                  predictions that cleared each tier&apos;s calibrated
                  probability gate — not backtests, not marketing.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-[12px]">
                {liveTiers.map((t) => (
                  <TierCard key={t.tier} tier={t} />
                ))}
              </div>
            </div>
          </section>

          {/* Non-live tiers — honest exclusion */}
          <section className="pb-[48px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="mb-[20px]">
                <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C]">
                  Tracked, but not offered
                </h2>
                <p className="text-[12px] text-gray-400 mt-[2px]">
                  Tiers whose live results didn&apos;t hold up — shown here
                  so you can see exactly what we rejected.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-[12px]">
                {otherTiers.map((t) => (
                  <TierCard key={t.tier} tier={t} />
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      {/* Today's qualified picks */}
      <section className="pb-[48px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="bg-white rounded-[1.25rem] border border-gray-100 overflow-hidden">
            <div className="p-[20px] md:p-[28px] border-b border-gray-100 flex items-center justify-between gap-[12px]">
              <div>
                <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C]">
                  Qualified picks — next {picks?.windowHours ?? 72}h
                </h2>
                <p className="text-[12px] text-gray-400 mt-[2px]">
                  Upcoming fixtures that cleared a tier gate right now.
                  When nothing qualifies, we show nothing — we don&apos;t
                  force picks.
                </p>
              </div>
              {picks && picks.picks.length > 0 && (
                <span className="text-[11px] font-mono-data text-gray-400 whitespace-nowrap">
                  {picks.picks.length} qualifying
                </span>
              )}
            </div>

            {livePicks.length === 0 && backtestPicks.length === 0 ? (
              <div className="p-[16px]">
                <EmptyState
                  icon="ri-checkbox-circle-line"
                  title="No picks qualify right now"
                  description="Every upcoming fixture is measured against the live-validated tier gates. When the model finds nothing good enough, the board stays empty."
                />
              </div>
            ) : (
              <div className="divide-y divide-gray-50">
                {[...livePicks, ...backtestPicks].map((p, i) => (
                  <div
                    key={`${p.tier}-${p.fixtureLabel}-${p.selection}-${i}`}
                    className="px-[20px] md:px-[28px] py-[14px] flex items-center gap-[12px] hover:bg-gray-50/40 transition-colors"
                  >
                    <div className="w-[86px] shrink-0">
                      <p className="text-[11px] font-mono-data text-gray-400">
                        {fmtKickoff(p.kickoffTime)}
                      </p>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-semibold text-[#0A0F1C] truncate">
                        {p.fixtureLabel}
                      </p>
                      <p className="text-[11px] text-gray-400 truncate">
                        {p.selectionLabel}
                        {p.odds != null && (
                          <span className="font-mono-data">
                            {" "}
                            · {p.odds.toFixed(2)}
                          </span>
                        )}
                        {p.flags.includes("no_market_price") && (
                          <span className="text-gray-300"> · no market price</span>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-[8px] shrink-0">
                      <span className="inline-flex items-center justify-center px-[8px] py-[3px] rounded-[8px] bg-[#0A0F1C] text-[#BFFF00] font-mono-data text-[11px] font-bold">
                        {p.tier}
                      </span>
                      <span
                        className={`font-mono-data text-[13px] font-bold tabular-nums ${
                          p.tierStatus === "live"
                            ? "text-[#16a34a]"
                            : "text-gray-400"
                        }`}
                        title="Calibrated model probability"
                      >
                        {Math.round(p.calibratedProb * 100)}%
                      </span>
                      {p.tierStatus === "backtest" && (
                        <span className="text-[9px] font-semibold uppercase tracking-wider text-gray-300">
                          backtest
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Methodology + CTA */}
      <section className="pb-[80px] md:pb-[120px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="max-w-[720px] mx-auto space-y-[24px]">
            <div className="bg-white rounded-[1.25rem] p-[24px] md:p-[32px] border border-gray-100">
              <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C] mb-[12px]">
                How these numbers are made
              </h2>
              <ul className="space-y-[8px] text-[13px] md:text-[14px] text-gray-500 !leading-[1.75] list-disc pl-[18px]">
                <li>
                  A pick only counts toward a tier when its{" "}
                  <strong>calibrated</strong> probability clears the tier
                  gate — the same threshold the live selector uses before
                  emitting a pick.
                </li>
                <li>
                  Hit rates are computed exclusively from settled
                  production predictions (correct/wrong; voids and pushes
                  are excluded from the rate but disclosed). Window:{" "}
                  {stats ? `${stats.window.days} days` : "—"}
                  {stats?.window.capped ? " (scan capped)" : ""}
                  {stats ? `, data generated ${fmtDate(stats.generatedAt)}` : ""}.
                </li>
                <li>
                  Tiers need at least {stats?.minSampleSize ?? 30} settled
                  decisions before a hit rate is shown — smaller samples
                  display the raw count instead of a misleading
                  percentage.
                </li>
                <li>
                  Q1 (Draw-No-Bet home) is suspended: its ~90% backtest
                  claim realized only ~60–67% live. Q2/Q3 remain
                  backtest-only until their live samples grow — they are
                  labeled, not hidden.
                </li>
                <li>
                  The full per-market breakdown — including the misses —
                  is on the{" "}
                  <Link
                    href="/track-record"
                    className="text-[#1B2A4A] font-semibold underline underline-offset-2"
                  >
                    public track record
                  </Link>
                  .
                </li>
              </ul>
            </div>

            <div className="bg-[#0A0F1C] rounded-[1.5rem] p-[32px] md:p-[48px] text-center">
              <h2 className="font-display font-bold text-[20px] md:text-[26px] text-white !leading-[1.2] !mb-[12px]">
                Get the picks, not the pitch
              </h2>
              <p className="text-[14px] text-white/50 max-w-[440px] mx-auto !leading-[1.75] !mb-[24px]">
                The same qualified tiers shown here power picks inside
                ODDLY — settled publicly, every time.
              </p>
              <div className="flex items-center justify-center gap-[12px]">
                <Link
                  href="/signup"
                  className="h-[44px] px-[24px] rounded-full bg-[#BFFF00] text-[#0A0F1C] text-[14px] font-semibold inline-flex items-center transition-all hover:brightness-110 active:scale-[0.98]"
                >
                  Get started free
                </Link>
                <Link
                  href="/login"
                  className="h-[44px] px-[24px] rounded-full border border-white/20 text-white text-[14px] font-semibold inline-flex items-center transition-all hover:bg-white/10 active:scale-[0.98]"
                >
                  Sign in
                </Link>
              </div>
            </div>

            <p className="text-center text-[12px] text-gray-400 !leading-[1.7] !mb-0 max-w-[640px] mx-auto">
              Past performance does not guarantee future results. Even
              well-calibrated probabilities lose regularly — these tiers
              win more often than chance, not every time. Predictions are
              probabilistic estimates for informational purposes, not
              betting advice. Please gamble responsibly.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
