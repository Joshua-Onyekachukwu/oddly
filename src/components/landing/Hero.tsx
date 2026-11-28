import Image from "next/image";
import Link from "next/link";
import type { ShowcaseData } from "@/lib/landing-showcase";
import { formatKickoff, marketLabel, pct } from "./format";

const STADIUM_BG =
  "https://images.unsplash.com/photo-1489944440615-453fc2b6a9a9?q=80&w=1920&auto=format&fit=crop";

function TierBadge({ tier }: { tier: string }) {
  const t = tier.toLowerCase().replace(/_/g, " ");
  const styles: Record<string, string> = {
    "very high": "bg-[#BFFF00]/10 text-[#BFFF00] border-[#BFFF00]/25",
    high: "bg-[#22C55E]/10 text-[#22C55E] border-[#22C55E]/25",
    medium: "bg-[#3B82F6]/10 text-[#3B82F6] border-[#3B82F6]/25",
    low: "bg-white/5 text-white/50 border-white/10",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-[10px] py-[3px] text-[10px] font-semibold uppercase tracking-[0.12em] ${styles[t] || styles.low}`}
    >
      {t}
    </span>
  );
}

function PickCard({ pick }: { pick: ShowcaseData["picks"][number] }) {
  const { fixture } = pick;
  const ko = formatKickoff(fixture.kickoff);
  const modelPct = pick.modelProbability * 100;
  const impliedPct = pick.impliedProbability * 100;

  return (
    <div className="relative">
      {/* glow */}
      <div className="absolute -inset-6 rounded-[2rem] bg-[#BFFF00]/[0.05] blur-2xl pointer-events-none" />

      <div className="relative rounded-[1.5rem] border border-white/10 bg-[#0D1424]/85 backdrop-blur-xl shadow-[0_30px_80px_-20px_rgba(0,0,0,0.7)] overflow-hidden">
        {/* header strip */}
        <div className="flex items-center justify-between px-[20px] pt-[16px] pb-[12px] border-b border-white/[0.06]">
          <div className="flex items-center gap-[8px]">
            <span className="relative flex h-[7px] w-[7px]">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#BFFF00] opacity-60" />
              <span className="relative inline-flex rounded-full h-[7px] w-[7px] bg-[#BFFF00]" />
            </span>
            <span className="font-mono-data text-[10px] font-semibold uppercase tracking-[0.18em] text-white/50">
              Oddly Pick · Live
            </span>
          </div>
          <span className="font-mono-data text-[10px] text-white/40">
            score <span className="text-[#BFFF00] font-semibold">{pick.opportunityScore}</span>/100
          </span>
        </div>

        {/* matchup */}
        <div className="px-[20px] py-[18px]">
          <div className="flex items-center justify-between gap-[12px]">
            <div className="flex items-center gap-[10px] min-w-0">
              {fixture.home.logo ? (
                <Image src={fixture.home.logo} alt={fixture.home.name} width={40} height={40} className="rounded-full" unoptimized />
              ) : (
                <span className="w-[40px] h-[40px] rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-[13px] font-bold text-white/60">{fixture.home.name[0]}</span>
              )}
              <div className="min-w-0">
                <p className="font-display text-[15px] font-semibold text-white truncate">{fixture.home.name}</p>
                <p className="text-[10px] uppercase tracking-[0.12em] text-white/35">Home</p>
              </div>
            </div>

            <div className="text-center shrink-0">
              <p className="font-mono-data text-[13px] font-bold text-white/80">{ko.time}</p>
              <p className="text-[9px] uppercase tracking-[0.14em] text-white/30">{ko.day}</p>
            </div>

            <div className="flex items-center gap-[10px] min-w-0 justify-end">
              <div className="min-w-0 text-right">
                <p className="font-display text-[15px] font-semibold text-white truncate">{fixture.away.name}</p>
                <p className="text-[10px] uppercase tracking-[0.12em] text-white/35">Away</p>
              </div>
              {fixture.away.logo ? (
                <Image src={fixture.away.logo} alt={fixture.away.name} width={40} height={40} className="rounded-full" unoptimized />
              ) : (
                <span className="w-[40px] h-[40px] rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-[13px] font-bold text-white/60">{fixture.away.name[0]}</span>
              )}
            </div>
          </div>

          <div className="mt-[14px] flex items-center justify-between text-[11px] text-white/40">
            <span className="uppercase tracking-[0.12em]">{fixture.league.name}</span>
            <span className="font-mono-data">{pick.modelVersion}</span>
          </div>
        </div>

        {/* prediction */}
        <div className="mx-[20px] mb-[16px] rounded-[14px] border border-white/[0.07] bg-white/[0.03] p-[16px]">
          <div className="flex items-start justify-between gap-[10px] mb-[12px]">
            <div>
              <p className="text-[10px] uppercase tracking-[0.14em] text-white/35 mb-[3px]">Model pick</p>
              <p className="font-display text-[16px] font-bold text-white leading-tight">
                {marketLabel(pick.market, pick.selection)}
              </p>
            </div>
            <div className="text-right">
              <p className="font-mono-data text-[20px] font-bold text-[#BFFF00] leading-none">{pct(pick.modelProbability, 1)}</p>
              <p className="text-[9px] uppercase tracking-[0.12em] text-white/35 mt-[3px]">model prob</p>
            </div>
          </div>

          {/* probability bar with market-implied marker */}
          <div className="relative h-[6px] rounded-full bg-white/10 mb-[6px]">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-[#BFFF00]/60 to-[#BFFF00]"
              style={{ width: `${Math.min(modelPct, 100)}%` }}
            />
            <div
              className="absolute -top-[3px] -bottom-[3px] w-[2px] bg-white/70"
              style={{ left: `${Math.min(impliedPct, 100)}%` }}
              title="Market implied"
            />
          </div>
          <div className="flex items-center justify-between font-mono-data text-[10px] text-white/40 mb-[12px]">
            <span>model {pct(pick.modelProbability, 1)}</span>
            <span>market {pct(pick.impliedProbability, 1)}</span>
          </div>

          <div className="grid grid-cols-3 gap-[8px] pt-[12px] border-t border-white/[0.06]">
            <div>
              <p className="font-mono-data text-[15px] font-bold text-white">{pick.odds.toFixed(2)}</p>
              <p className="text-[9px] uppercase tracking-[0.12em] text-white/35">best odds</p>
            </div>
            <div>
              <p className="font-mono-data text-[15px] font-bold text-[#22C55E]">+{(pick.edge * 100).toFixed(1)}%</p>
              <p className="text-[9px] uppercase tracking-[0.12em] text-white/35">edge vs market</p>
            </div>
            <div className="text-right">
              <TierBadge tier={pick.confidenceTier} />
              <p className="text-[9px] uppercase tracking-[0.12em] text-white/35 mt-[4px]">confidence</p>
            </div>
          </div>
        </div>

        <p className="px-[20px] pb-[16px] text-[10px] leading-relaxed text-white/30">
          Predictions are probabilistic, not guarantees. 18+ only — please gamble responsibly.
        </p>
      </div>
    </div>
  );
}

export default function Hero({ data }: { data: ShowcaseData }) {
  const pick = data.picks[0] || null;
  const fmt = (n: number) =>
    n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;

  return (
    <section className="relative overflow-hidden bg-[#070B14]">
      {/* Real stadium photography */}
      <div className="absolute inset-0">
        <Image
          src={STADIUM_BG}
          alt="Football stadium under floodlights at night"
          fill
          priority
          sizes="100vw"
          className="object-cover object-center opacity-55"
          unoptimized={false}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#070B14]/80 via-[#070B14]/55 to-[#070B14]" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#070B14]/85 via-transparent to-[#070B14]/60" />
      </div>

      {/* hairline grid */}
      <div
        className="absolute inset-0 opacity-[0.05] pointer-events-none"
        style={{
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.6) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.6) 1px, transparent 1px)",
          backgroundSize: "72px 72px",
        }}
      />

      <div className="relative container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] pt-[120px] md:pt-[150px] pb-[56px] md:pb-[80px]">
        <div className="grid grid-cols-1 lg:grid-cols-[1.05fr_0.95fr] gap-[48px] lg:gap-[64px] items-center">
          {/* Copy */}
          <div>
            <div className="inline-flex items-center gap-[10px] rounded-full border border-white/10 bg-white/[0.04] backdrop-blur px-[14px] py-[7px] mb-[28px]">
              <span className="relative flex h-[7px] w-[7px]">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#BFFF00] opacity-60" />
                <span className="relative inline-flex rounded-full h-[7px] w-[7px] bg-[#BFFF00]" />
              </span>
              <span className="font-mono-data text-[10px] font-semibold uppercase tracking-[0.18em] text-white/70">
                Ensemble model · live
              </span>
            </div>

            <h1 className="font-display font-bold text-white leading-[0.95] tracking-[-0.03em] text-[52px] md:text-[68px] xl:text-[80px]">
              Oddly
              <br />
              <span className="text-[#BFFF00]">accurate.</span>
            </h1>

            <p className="mt-[24px] max-w-[520px] text-[16px] md:text-[17px] leading-[1.7] text-white/60">
              ODDLY reads form, xG, injuries, predicted lineups and odds movement
              across {data.stats.totalLeagues || "20+"} leagues — then shows you
              the real probability, a confidence tier and a data-quality score on
              every pick.{" "}
              <span className="text-white/85">
                When nothing clears the bar, we say nothing.
              </span>
            </p>

            <div className="mt-[36px] flex flex-wrap items-center gap-[12px]">
              <Link
                href="/signup"
                className="group inline-flex items-center gap-[8px] font-display font-semibold text-[15px] rounded-full bg-[#BFFF00] text-[#0A0F1C] py-[14px] px-[28px] transition-all duration-300 hover:shadow-[0_0_36px_rgba(191,255,0,0.25)] active:scale-[0.97]"
              >
                Start free
                <span className="w-[22px] h-[22px] rounded-full bg-[#0A0F1C]/10 flex items-center justify-center transition-transform duration-300 group-hover:translate-x-[2px]">
                  <i className="ri-arrow-right-up-line text-[13px]" />
                </span>
              </Link>
              <a
                href="#board"
                className="inline-flex items-center gap-[8px] font-display font-medium text-[15px] rounded-full text-white/70 hover:text-white py-[14px] px-[28px] border border-white/15 hover:border-white/30 transition-all duration-300"
              >
                See today&apos;s board
              </a>
            </div>

            {/* live stats */}
            <div className="mt-[44px] flex flex-wrap items-center gap-x-[28px] gap-y-[10px]">
              {[
                { v: fmt(data.stats.totalFixtures) || "27k", l: "matches analyzed" },
                { v: `${data.stats.totalLeagues || "20"}+`, l: "leagues covered" },
                { v: fmt(data.stats.fixturesNext72h) || "—", l: "fixtures next 72h" },
              ].map((s, i) => (
                <div key={s.l} className="flex items-baseline gap-[8px]">
                  {i > 0 && <span className="hidden sm:inline w-[1px] h-[18px] bg-white/10" />}
                  <span className="font-mono-data text-[20px] md:text-[24px] font-bold text-white">{s.v}</span>
                  <span className="text-[11px] uppercase tracking-[0.12em] text-white/40">{s.l}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Live pick card */}
          <div className="lg:justify-self-end w-full max-w-[460px]">
            {pick ? (
              <PickCard pick={pick} />
            ) : (
              <div className="rounded-[1.5rem] border border-white/10 bg-[#0D1424]/80 backdrop-blur-xl p-[32px] text-center">
                <p className="font-display text-[18px] font-semibold text-white mb-[8px]">
                  The board is live.
                </p>
                <p className="text-[13px] text-white/50 leading-relaxed">
                  Create a free account to see tonight&apos;s picks with full
                  probability breakdowns.
                </p>
                <Link
                  href="/signup"
                  className="mt-[20px] inline-flex font-display font-semibold text-[14px] rounded-full bg-[#BFFF00] text-[#0A0F1C] py-[11px] px-[24px]"
                >
                  Get access
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
