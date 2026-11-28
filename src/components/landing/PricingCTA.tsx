import Link from "next/link";

export default function PricingCTA() {
  return (
    <section id="pricing" className="relative bg-[#0A0F1C] py-[90px] md:py-[130px]">
      <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
        <div className="text-center max-w-[640px] mx-auto mb-[56px]">
          <p className="font-mono-data text-[11px] font-semibold uppercase tracking-[0.2em] text-[#BFFF00]/80 mb-[14px]">
            Pricing
          </p>
          <h2 className="font-display font-bold text-white text-[32px] md:text-[44px] leading-[1.08] tracking-[-0.02em] mb-[16px]">
            Free now. Pro when it earns it.
          </h2>
          <p className="text-[15px] leading-[1.7] text-white/50">
            ODDLY is free while we grow — full board, every market, every label.
            Premium tiers are planned for alerts and deeper tooling, not for
            hiding predictions behind a paywall.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-[16px] max-w-[860px] mx-auto">
          {/* Free */}
          <div className="rounded-[1.5rem] border border-white/[0.1] bg-white/[0.03] p-[32px] flex flex-col">
            <div className="flex items-center justify-between mb-[8px]">
              <h3 className="font-display text-[20px] font-bold text-white">Free</h3>
              <span className="rounded-full bg-[#BFFF00]/10 text-[#BFFF00] border border-[#BFFF00]/25 px-[10px] py-[3px] text-[10px] font-bold uppercase tracking-[0.12em]">
                Available now
              </span>
            </div>
            <p className="font-mono-data text-[34px] font-bold text-white mb-[20px]">
              $0<span className="text-[13px] text-white/40 font-normal"> / forever-ish</span>
            </p>
            <ul className="space-y-[10px] mb-[28px] flex-1">
              {[
                "Full prediction board — 20+ leagues",
                "Every market: 1X2, O/U, BTTS, DC, DNB",
                "Confidence tiers & data-quality scores on every pick",
                "Ticket of the Day (when it clears the bar)",
                "Value-bet edge detection",
              ].map((f) => (
                <li key={f} className="flex items-start gap-[10px] text-[13px] text-white/60">
                  <i className="ri-checkbox-circle-line text-[#BFFF00] text-[15px] mt-[1px] shrink-0" />
                  {f}
                </li>
              ))}
            </ul>
            <Link
              href="/signup"
              className="block text-center font-display font-semibold text-[14px] rounded-full bg-white/10 hover:bg-white/15 text-white py-[13px] transition-colors duration-300"
            >
              Create free account
            </Link>
          </div>

          {/* Pro — planned */}
          <div className="rounded-[1.5rem] border border-white/[0.08] bg-white/[0.015] p-[32px] flex flex-col relative overflow-hidden">
            <div className="absolute top-[-40px] right-[-40px] w-[160px] h-[160px] rounded-full bg-[#BFFF00]/[0.05] blur-[60px] pointer-events-none" />
            <div className="flex items-center justify-between mb-[8px]">
              <h3 className="font-display text-[20px] font-bold text-white/80">Pro</h3>
              <span className="rounded-full bg-white/[0.06] text-white/45 border border-white/10 px-[10px] py-[3px] text-[10px] font-bold uppercase tracking-[0.12em]">
                In development
              </span>
            </div>
            <p className="font-mono-data text-[34px] font-bold text-white/50 mb-[20px]">
              Soon<span className="text-[13px] text-white/30 font-normal"> / founding pricing</span>
            </p>
            <ul className="space-y-[10px] mb-[28px] flex-1">
              {[
                "Everything in Free",
                "Edge & value alerts the moment they appear",
                "Accumulator builder with correlation checks",
                "Rollover & bankroll tracking",
                "Predicted lineups & injury intel per match",
              ].map((f) => (
                <li key={f} className="flex items-start gap-[10px] text-[13px] text-white/40">
                  <i className="ri-add-circle-line text-white/25 text-[15px] mt-[1px] shrink-0" />
                  {f}
                </li>
              ))}
            </ul>
            <span className="block text-center font-display font-semibold text-[14px] rounded-full border border-white/10 text-white/35 py-[13px] cursor-default">
              Notify me at launch
            </span>
          </div>
        </div>

        <p className="text-center mt-[32px] text-[12px] text-white/30 max-w-[520px] mx-auto leading-relaxed">
          ODDLY provides probabilistic analysis for informational purposes. We are
          not a bookmaker and do not accept bets. 18+ only — please gamble
          responsibly.
        </p>
      </div>
    </section>
  );
}
