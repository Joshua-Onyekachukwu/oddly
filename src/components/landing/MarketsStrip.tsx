import Image from "next/image";
import type { ShowcaseData } from "@/lib/landing-showcase";

const MARKETS = [
  { name: "1X2", desc: "Home / Draw / Away" },
  { name: "Over / Under", desc: "Goal lines 0.5–4.5" },
  { name: "BTTS", desc: "Both teams to score" },
  { name: "Double Chance", desc: "1X · X2 · 12" },
  { name: "Draw No Bet", desc: "Stake back if drawn" },
];

export default function MarketsStrip({ data }: { data: ShowcaseData }) {
  return (
    <section className="relative bg-[#0D1321] py-[80px] md:py-[110px] border-y border-white/[0.05]">
      <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
        <div className="text-center mb-[48px]">
          <p className="font-mono-data text-[11px] font-semibold uppercase tracking-[0.2em] text-[#BFFF00]/80 mb-[14px]">
            Coverage
          </p>
          <h2 className="font-display font-bold text-white text-[30px] md:text-[42px] leading-[1.08] tracking-[-0.02em]">
            {data.stats.totalLeagues || "20+"} leagues. Every market that matters.
          </h2>
        </div>

        {/* Markets */}
        <div className="flex flex-wrap justify-center gap-[10px] mb-[56px]">
          {MARKETS.map((m) => (
            <div
              key={m.name}
              className="rounded-full border border-white/10 bg-white/[0.03] px-[20px] py-[10px] text-center hover:border-[#BFFF00]/30 transition-colors duration-300"
            >
              <span className="block font-display text-[14px] font-semibold text-white">{m.name}</span>
              <span className="block text-[10px] uppercase tracking-[0.1em] text-white/35 mt-[2px]">{m.desc}</span>
            </div>
          ))}
        </div>

        {/* League crests — real logos from the coverage DB */}
        {data.leagues.length > 0 && (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-7 gap-x-[16px] gap-y-[28px] items-center justify-items-center">
            {data.leagues.map((l) => (
              <div key={l.name} className="group flex flex-col items-center gap-[8px]">
                {l.logo ? (
                  <Image
                    src={l.logo}
                    alt={`${l.name} crest`}
                    width={44}
                    height={44}
                    className="rounded-full opacity-80 group-hover:opacity-100 group-hover:scale-110 transition-all duration-300"
                    unoptimized
                  />
                ) : (
                  <span className="w-[44px] h-[44px] rounded-full bg-white/[0.06] border border-white/10" />
                )}
                <span className="text-[10px] text-white/40 group-hover:text-white/70 transition-colors text-center leading-tight max-w-[90px]">
                  {l.name}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
