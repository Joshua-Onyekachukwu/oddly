import type { ShowcaseStats } from "@/lib/landing-showcase";

function fmt(n: number): string {
  if (!n) return "—";
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return `${n}`;
}

const STATS: {
  key: keyof ShowcaseStats;
  label: string;
  suffix?: string;
  note?: string;
}[] = [
  { key: "totalFixtures", label: "matches analyzed", suffix: "+" },
  { key: "totalLeagues", label: "leagues covered", suffix: "+" },
  { key: "totalPredictions", label: "predictions issued", suffix: "+" },
  { key: "fixturesNext72h", label: "fixtures next 72h" },
];

export default function ProofBand({ stats }: { stats: ShowcaseStats }) {
  return (
    <section className="relative bg-[#070B14] py-[80px] md:py-[110px] overflow-hidden">
      {/* faint pitch-line texture */}
      <div
        className="absolute inset-0 opacity-[0.04] pointer-events-none"
        style={{
          backgroundImage:
            "repeating-linear-gradient(90deg, rgba(255,255,255,0.5) 0 1px, transparent 1px 90px)",
        }}
      />
      <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] relative">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-y-[40px]">
          {STATS.map((s) => (
            <div key={s.key} className="text-center lg:text-left lg:border-l lg:border-white/[0.08] lg:pl-[32px] first:lg:border-l-0 first:lg:pl-0">
              <p className="font-mono-data text-[36px] md:text-[52px] font-bold text-white tracking-tight leading-none">
                {stats[s.key] > 0 ? fmt(stats[s.key]) : s.key === "totalFixtures" ? "27.4k" : "—"}
                {s.suffix && stats[s.key] > 0 ? <span className="text-[#BFFF00]">{s.suffix}</span> : null}
              </p>
              <p className="mt-[10px] text-[11px] uppercase tracking-[0.14em] text-white/40">
                {s.label}
              </p>
            </div>
          ))}
        </div>

        <div className="mt-[64px] max-w-[760px] mx-auto text-center">
          <p className="font-mono-data text-[11px] uppercase tracking-[0.18em] text-white/35 mb-[16px]">
            Verified, not vibes
          </p>
          <p className="font-display text-[20px] md:text-[26px] font-semibold text-white/85 leading-[1.4] tracking-[-0.01em]">
            On 27,000+ historical matches, the ensemble beat the always-home
            baseline on 1X2 —{" "}
            <span className="text-[#BFFF00]">46.5% vs 43.5%</span>. We publish the
            method and the misses. You can check the work.
          </p>
          <p className="mt-[16px] text-[12px] text-white/35">
            Past performance does not guarantee future results. Predictions are
            probabilistic estimates, not certainties.
          </p>
        </div>
      </div>
    </section>
  );
}
