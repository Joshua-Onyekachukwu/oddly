import type { Metadata } from "next";
import Link from "next/link";
import { getTrackRecord, type TrackRecordResponse } from "@/lib/track-record";
import { EmptyState } from "@/components/ui/EmptyState";
import { RetryButton } from "./retry-button";

export const metadata: Metadata = {
  title: "Model Track Record",
  description:
    "Real settled results from ODDLY's football prediction model — accuracy by market, probability calibration, and a 30-day settlement trend. No cherry-picking.",
};

// Revalidate the page at most once per hour; data is also cached in the lib query path.
export const revalidate = 3600;

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function fmtWindow(start: string, end: string): string {
  return `${fmtDate(start)} – ${fmtDate(end)}`;
}

function accuracyColor(acc: number | null): string {
  if (acc === null) return "text-gray-300";
  if (acc >= 60) return "text-[#16a34a]";
  if (acc >= 50) return "text-[#65a30d]";
  if (acc >= 40) return "text-[#d97706]";
  return "text-[#dc2626]";
}

function BandCell({ band }: { band: TrackRecordResponse["markets"][number]["bands"][number] }) {
  if (band.settled === 0) {
    return <span className="text-gray-300">—</span>;
  }
  if (!band.sufficient) {
    return (
      <span className="text-gray-400" title={`${band.settled} settled — below minimum sample of 10`}>
        {band.settled} <span className="text-[10px]">(low n)</span>
      </span>
    );
  }
  return <span className={accuracyColor(band.accuracy)}>{band.accuracy}%</span>;
}

function DailyChart({ daily }: { daily: TrackRecordResponse["daily"] }) {
  const max = Math.max(...daily.map((d) => d.accuracy ?? 0), 1);
  return (
    <div className="flex items-end gap-[4px] h-[140px]">
      {daily.map((d) => {
        const h = d.accuracy === null ? 4 : Math.max(6, Math.round((d.accuracy / max) * 120));
        return (
          <div
            key={d.date}
            className="flex-1 flex flex-col items-center justify-end group relative"
            style={{ height: "100%" }}
          >
            <div
              className={`w-full rounded-t-[3px] transition-colors ${
                d.accuracy === null
                  ? "bg-gray-200"
                  : d.accuracy >= 55
                    ? "bg-[#BFFF00] group-hover:bg-[#a8e600]"
                    : d.accuracy >= 45
                      ? "bg-[#1B2A4A]/40 group-hover:bg-[#1B2A4A]/60"
                      : "bg-[#1B2A4A]/20 group-hover:bg-[#1B2A4A]/40"
              }`}
              style={{ height: `${h}px` }}
            />
            <div className="absolute -top-[8px] left-1/2 -translate-x-1/2 hidden group-hover:block z-10 bg-[#0A0F1C] text-white text-[10px] font-mono-data px-[8px] py-[4px] rounded-[6px] whitespace-nowrap">
              {d.date.slice(5)} · {d.settled} settled
              {d.accuracy !== null ? ` · ${d.accuracy}%` : ""}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default async function TrackRecordPage() {
  let data: TrackRecordResponse | null = null;
  let error: string | null = null;
  try {
    data = await getTrackRecord();
  } catch (e) {
    error = e instanceof Error ? e.message : "Failed to load track record";
  }

  const marketsCovered = data?.markets.length ?? 0;

  return (
    <div className="bg-[#F8FAFC] min-h-screen">
      {/* Hero */}
      <section className="pt-[120px] md:pt-[140px] pb-[48px] md:pb-[64px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] text-center">
          <div className="inline-flex items-center gap-[8px] mb-[16px]">
            <span className="w-[6px] h-[6px] rounded-full bg-[#BFFF00]"></span>
            <span className="text-[11px] font-semibold tracking-[0.15em] uppercase font-display text-[#1B2A4A]">
              Transparency
            </span>
          </div>
          <h1 className="font-display !text-[32px] md:!text-[44px] lg:!text-[52px] !leading-[1.1] !tracking-[-0.03em] !mb-[16px] text-[#0A0F1C]">
            Model <span className="text-[#1B2A4A]">Track Record</span>
          </h1>
          <p className="text-[15px] md:text-[17px] text-gray-500 max-w-[640px] mx-auto !leading-[1.75]">
            Every prediction ODDLY makes is tracked and settled against real
            results. This page shows the actual numbers — including the misses.
          </p>
        </div>
      </section>

      {/* Error state */}
      {error && (
        <section className="pb-[80px]">
          <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
            <div className="max-w-[480px] mx-auto text-center py-[48px] bg-white rounded-[14px] border border-gray-100">
              <div className="inline-flex items-center justify-center w-[48px] h-[48px] rounded-[12px] bg-red-50 mb-[12px]">
                <i className="ri-error-warning-line text-[22px] text-red-500"></i>
              </div>
              <h3 className="text-[15px] font-semibold text-[#0A0F1C] mb-[4px]">
                Couldn&apos;t load track record
              </h3>
              <p className="text-[13px] text-gray-400 mb-[20px]">
                {error}
              </p>
              <RetryButton />
            </div>
          </div>
        </section>
      )}

      {/* Empty state */}
      {!error && data && data.overall.settled === 0 && (
        <section className="pb-[80px]">
          <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
            <EmptyState
              icon="ri-line-chart-line"
              title="No settled predictions yet"
              description="The track record will populate automatically as predictions settle against real match results. Check back soon."
            />
          </div>
        </section>
      )}

      {data && data.overall.settled > 0 && (
        <>
          {/* Headline stats */}
          <section className="pb-[48px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-[12px]">
                {[
                  {
                    label: "Settled Accuracy",
                    value: data.overall.accuracy !== null ? `${data.overall.accuracy}%` : "—",
                    sub: data.overall.sufficient
                      ? `${data.overall.correct} of ${data.overall.settled} correct`
                      : `only ${data.overall.settled} settled — too early`,
                  },
                  {
                    label: "Predictions Settled",
                    value: data.overall.settled.toLocaleString(),
                    sub: `${data.overall.void} void · ${data.window.rowsScanned.toLocaleString()} rows scanned`,
                  },
                  {
                    label: "Markets Covered",
                    value: String(marketsCovered),
                    sub: data.markets.slice(0, 3).map((m) => m.market).join(", ") + (marketsCovered > 3 ? "…" : ""),
                  },
                  {
                    label: "Window",
                    value: `${data.window.days} days`,
                    sub: fmtWindow(data.window.start, data.window.end),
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

          {/* Daily trend */}
          <section className="pb-[48px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="bg-white rounded-[1.25rem] p-[20px] md:p-[28px] border border-gray-100">
                <div className="flex items-center justify-between mb-[20px]">
                  <div>
                    <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C]">
                      Daily settlement trend
                    </h2>
                    <p className="text-[12px] text-gray-400 mt-[2px]">
                      Accuracy per day over the last 30 days
                    </p>
                  </div>
                  <span className="text-[11px] font-mono-data text-gray-400">
                    generated {fmtDate(data.generatedAt)}
                  </span>
                </div>
                <DailyChart daily={data.daily} />
                <div className="flex justify-between mt-[8px]">
                  <span className="text-[10px] text-gray-400 font-mono-data">
                    {data.daily[0]?.date.slice(5)}
                  </span>
                  <span className="text-[10px] text-gray-400 font-mono-data">
                    {data.daily[data.daily.length - 1]?.date.slice(5)}
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Per-market breakdown */}
          <section className="pb-[48px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="bg-white rounded-[1.25rem] border border-gray-100 overflow-hidden">
                <div className="p-[20px] md:p-[28px] border-b border-gray-100">
                  <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C]">
                    Accuracy by market
                  </h2>
                  <p className="text-[12px] text-gray-400 mt-[2px]">
                    Calibration bands show hit rate inside predicted-probability
                    ranges — low-sample buckets are flagged instead of shown as
                    misleading rates.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="border-b border-gray-100 bg-gray-50/50">
                        <th className="px-[20px] py-[10px] text-[10px] font-semibold text-gray-400 uppercase tracking-wider">
                          Market
                        </th>
                        <th className="px-[16px] py-[10px] text-[10px] font-semibold text-gray-400 uppercase tracking-wider text-right">
                          Settled
                        </th>
                        <th className="px-[16px] py-[10px] text-[10px] font-semibold text-gray-400 uppercase tracking-wider text-right">
                          Accuracy
                        </th>
                        <th className="px-[16px] py-[10px] text-[10px] font-semibold text-gray-400 uppercase tracking-wider text-right">
                          Avg prob
                        </th>
                        {data.markets[0]?.bands.map((b) => (
                          <th
                            key={b.label}
                            className="px-[12px] py-[10px] text-[10px] font-semibold text-gray-400 uppercase tracking-wider text-right"
                          >
                            {b.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.markets.map((m) => (
                        <tr key={m.market} className="border-b border-gray-50 last:border-0 hover:bg-gray-50/40 transition-colors">
                          <td className="px-[20px] py-[12px] text-[13px] font-semibold text-[#0A0F1C]">
                            {m.market}
                          </td>
                          <td className="px-[16px] py-[12px] text-[13px] font-mono-data text-gray-500 text-right tabular-nums">
                            {m.settled}
                          </td>
                          <td className={`px-[16px] py-[12px] text-[13px] font-mono-data font-bold text-right tabular-nums ${accuracyColor(m.accuracy)}`}>
                            {m.accuracy !== null ? `${m.accuracy}%` : m.settled > 0 ? `${m.settled} settled` : "—"}
                          </td>
                          <td className="px-[16px] py-[12px] text-[13px] font-mono-data text-gray-500 text-right tabular-nums">
                            {m.avgPredictedProbability !== null
                              ? `${Math.round(m.avgPredictedProbability * 100)}%`
                              : "—"}
                          </td>
                          {m.bands.map((b) => (
                            <td key={b.label} className="px-[12px] py-[12px] text-[12px] font-mono-data text-right tabular-nums">
                              <BandCell band={b} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Overall calibration */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-[12px] mt-[16px]">
                <div className="bg-white rounded-[14px] p-[18px] border border-gray-100">
                  <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-[6px]">
                    Avg predicted probability
                  </p>
                  <p className="font-mono-data text-[22px] font-bold text-[#0A0F1C] tabular-nums">
                    {data.overall.calibration.avgPredictedProbability !== null
                      ? `${Math.round(data.overall.calibration.avgPredictedProbability * 100)}%`
                      : "—"}
                  </p>
                </div>
                <div className="bg-white rounded-[14px] p-[18px] border border-gray-100">
                  <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-[6px]">
                    Actual hit rate
                  </p>
                  <p className={`font-mono-data text-[22px] font-bold tabular-nums ${accuracyColor(data.overall.calibration.actualAccuracy !== null ? data.overall.calibration.actualAccuracy * 100 : null)}`}>
                    {data.overall.calibration.actualAccuracy !== null
                      ? `${Math.round(data.overall.calibration.actualAccuracy * 1000) / 10}%`
                      : "—"}
                  </p>
                </div>
                <div className="bg-white rounded-[14px] p-[18px] border border-gray-100">
                  <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-[6px]">
                    Brier score
                  </p>
                  <p className="font-mono-data text-[22px] font-bold text-[#0A0F1C] tabular-nums">
                    {data.overall.brierScore !== null ? data.overall.brierScore : "—"}
                  </p>
                  <p className="text-[10px] text-gray-400 mt-[2px]">lower is better (0–1)</p>
                </div>
              </div>
            </div>
          </section>

          {/* Methodology + CTA */}
          <section className="pb-[80px] md:pb-[120px]">
            <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
              <div className="max-w-[720px] mx-auto space-y-[24px]">
                <div className="bg-white rounded-[1.25rem] p-[24px] md:p-[32px] border border-gray-100">
                  <h2 className="font-display font-bold text-[16px] md:text-[18px] text-[#0A0F1C] mb-[12px]">
                    How this is measured
                  </h2>
                  <ul className="space-y-[8px] text-[13px] md:text-[14px] text-gray-500 !leading-[1.75] list-disc pl-[18px]">
                    <li>
                      Every prediction is settled automatically against final
                      scores from ESPN. A selection is &quot;correct&quot; only if
                      that exact outcome occurred; voided markets (e.g. abandoned
                      matches) are excluded from accuracy but counted separately.
                    </li>
                    <li>
                      Accuracy is the share of settled predictions that hit.
                      Calibration bands show whether the model&apos;s stated
                      confidence matches reality — a well-calibrated model at
                      70% should win roughly 70% of the time.
                    </li>
                    <li>
                      Buckets with fewer than {data.minSampleSize} settled
                      predictions are flagged as low-sample rather than shown as
                      a rate, and are excluded from headline accuracy where
                      noted.
                    </li>
                    <li>
                      Window: {fmtWindow(data.window.start, data.window.end)}
                      {data.window.capped ? " (scan capped — see API for details)" : ""}.
                      Data generated {fmtDate(data.generatedAt)}.
                    </li>
                  </ul>
                </div>

                <div className="bg-[#0A0F1C] rounded-[1.5rem] p-[32px] md:p-[48px] text-center">
                  <h2 className="font-display font-bold text-[20px] md:text-[26px] text-white !leading-[1.2] !mb-[12px]">
                    See the picks behind the numbers
                  </h2>
                  <p className="text-[14px] text-white/50 max-w-[440px] mx-auto !leading-[1.75] !mb-[24px]">
                    ODDLY settles every prediction publicly — what you see here is
                    the same data shown inside the app.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-[12px]">
                    <Link
                      href="/locks"
                      className="h-[44px] px-[24px] rounded-full bg-[#BFFF00] text-[#0A0F1C] text-[14px] font-semibold inline-flex items-center transition-all hover:brightness-110 active:scale-[0.98]"
                    >
                      See Locks &amp; Edges
                    </Link>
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
                  Past performance does not guarantee future results. Football
                  outcomes are inherently uncertain — even well-calibrated
                  probabilities lose regularly. Predictions are probabilistic
                  estimates for informational purposes, not betting advice. Please
                  gamble responsibly.
                </p>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
