import type { ShowcaseData } from "@/lib/landing-showcase";

const TIERS = [
  {
    name: "ELITE",
    prob: "≥ 70%",
    desc: "Model probability of 70% or higher after data-quality checks. Our strongest reads — still probabilities, never guarantees.",
    chip: "bg-[#FEF3C7] text-[#92400E]",
    bar: "bg-[#F59E0B]",
  },
  {
    name: "HIGH",
    prob: "60–69%",
    desc: "Solid edge of confidence. Shown with the same probability and quality context as every other pick.",
    chip: "bg-[#DCFCE7] text-[#166534]",
    bar: "bg-[#22C55E]",
  },
  {
    name: "MEDIUM",
    prob: "50–59%",
    desc: "A lean, not a lock. The label tells you the model itself is only moderately convinced.",
    chip: "bg-[#DBEAFE] text-[#1E40AF]",
    bar: "bg-[#3B82F6]",
  },
  {
    name: "LOW",
    prob: "< 50% / thin data",
    desc: "Low confidence — or data too sparse to trust. We publish it anyway, clearly labeled. Hiding it would be the dishonest move.",
    chip: "bg-white/10 text-white/60",
    bar: "bg-white/30",
  },
];

export default function Honesty({ data }: { data: ShowcaseData }) {
  return (
    <section id="honesty" className="relative bg-[#0A0F1C] py-[90px] md:py-[130px] overflow-hidden">
      {/* ambient glow */}
      <div className="absolute top-[10%] left-[-10%] w-[500px] h-[500px] rounded-full bg-[#BFFF00]/[0.04] blur-[120px] pointer-events-none" />

      <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] relative">
        <div className="max-w-[720px] mb-[64px]">
          <p className="font-mono-data text-[11px] font-semibold uppercase tracking-[0.2em] text-[#BFFF00]/80 mb-[14px]">
            The ODDLY difference
          </p>
          <h2 className="font-display font-bold text-white text-[34px] md:text-[48px] leading-[1.05] tracking-[-0.02em] mb-[20px]">
            We show our work.{" "}
            <span className="text-white/40">Even when it&apos;s ugly.</span>
          </h2>
          <p className="text-[15px] md:text-[16px] leading-[1.75] text-white/55 max-w-[640px]">
            Every tipster account posts winners and deletes losers. ODDLY publishes
            the probability, the confidence tier and a 0–100 data-quality score on
            every single prediction — and when the data is too thin to trust, the
            label says so. Honesty isn&apos;t a feature we added. It&apos;s the
            product.
          </p>
        </div>

        {/* Confidence tiers */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-[14px] mb-[14px]">
          {TIERS.map((t) => (
            <div
              key={t.name}
              className="rounded-[1.25rem] border border-white/[0.07] bg-white/[0.02] p-[24px] hover:border-white/[0.14] transition-colors duration-300"
            >
              <div className="flex items-center justify-between mb-[16px]">
                <span className={`rounded-full px-[10px] py-[4px] text-[10px] font-bold tracking-[0.1em] ${t.chip}`}>
                  {t.name}
                </span>
                <span className="font-mono-data text-[11px] text-white/35">{t.prob}</span>
              </div>
              <div className={`h-[3px] rounded-full ${t.bar} mb-[16px] w-[40px]`} />
              <p className="text-[13px] leading-[1.65] text-white/50">{t.desc}</p>
            </div>
          ))}
        </div>

        {/* Ticket of the Day + data quality */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-[14px] mt-[14px]">
          {/* Abstention card */}
          <div className="relative rounded-[1.25rem] border border-[#BFFF00]/20 bg-gradient-to-br from-[#BFFF00]/[0.06] to-transparent p-[28px] md:p-[32px] overflow-hidden">
            <div className="flex items-center gap-[10px] mb-[16px]">
              <span className="w-[26px] h-[26px] rounded-[8px] bg-[#BFFF00]/15 flex items-center justify-center">
                <i className="ri-shield-check-line text-[#BFFF00] text-[14px]" />
              </span>
              <span className="font-mono-data text-[10px] font-semibold uppercase tracking-[0.18em] text-[#BFFF00]/80">
                Ticket of the Day
              </span>
            </div>
            {data.ticketActive ? (
              <>
                <h3 className="font-display text-[20px] font-bold text-white mb-[10px]">
                  Today&apos;s ticket is live.
                </h3>
                <p className="text-[13px] leading-[1.7] text-white/55">
                  Legs cleared the confidence bar this morning. Open the dashboard
                  to see the full slip — every leg carries its own probability and
                  quality label.
                </p>
              </>
            ) : (
              <>
                <h3 className="font-display text-[20px] font-bold text-white mb-[10px]">
                  No ticket today. The model passed.
                </h3>
                <p className="text-[13px] leading-[1.7] text-white/55">
                  When no leg clears the confidence bar, Ticket of the Day
                  abstains instead of forcing a bet. Most tipster accounts would
                  have posted a ticket anyway. We don&apos;t.
                </p>
              </>
            )}
          </div>

          {/* Data quality */}
          <div className="rounded-[1.25rem] border border-white/[0.07] bg-white/[0.02] p-[28px] md:p-[32px]">
            <div className="flex items-center gap-[10px] mb-[16px]">
              <span className="w-[26px] h-[26px] rounded-[8px] bg-white/[0.06] flex items-center justify-center">
                <i className="ri-database-2-line text-white/70 text-[14px]" />
              </span>
              <span className="font-mono-data text-[10px] font-semibold uppercase tracking-[0.18em] text-white/50">
                Data-quality score
              </span>
            </div>
            <h3 className="font-display text-[20px] font-bold text-white mb-[10px]">
              Confidence is earned, not assumed.
            </h3>
            <p className="text-[13px] leading-[1.7] text-white/55 mb-[18px]">
              Each fixture gets a 0–100 score for how much trustworthy data feeds
              its prediction — form depth, xG coverage, lineup certainty, odds
              availability. Insufficient data forces a LOW tier. The model can
              abstain; it can&apos;t bluff.
            </p>
            {/* quality meter visual */}
            <div className="space-y-[8px]">
              {[
                { label: "Deep data — full form + xG + lineups", w: "92%", c: "bg-[#BFFF00]" },
                { label: "Partial — some gaps in coverage", w: "58%", c: "bg-[#F59E0B]" },
                { label: "Thin — model capped at LOW", w: "24%", c: "bg-white/30" },
              ].map((q) => (
                <div key={q.label} className="flex items-center gap-[12px]">
                  <div className="flex-1 h-[4px] rounded-full bg-white/[0.07] overflow-hidden">
                    <div className={`h-full rounded-full ${q.c}`} style={{ width: q.w }} />
                  </div>
                  <span className="font-mono-data text-[10px] text-white/40 w-[44px] text-right">{q.w}</span>
                  <span className="text-[10px] text-white/35 w-[190px] hidden sm:block truncate">{q.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
