import Image from "next/image";
import Link from "next/link";
import type { ShowcaseData } from "@/lib/landing-showcase";
import { formatKickoff, marketLabel } from "./format";

const ACTION_PHOTO =
  "https://images.unsplash.com/photo-1560272564-c83b66b1ad12?q=80&w=1200&auto=format&fit=crop";

const STEPS = [
  {
    n: "01",
    title: "We watch everything",
    body: "Every fixture across 20+ leagues is enriched with form, expected goals (xG on ~98% of fixtures), injuries, predicted lineups, head-to-head and live odds movement. No vibes — just data.",
  },
  {
    n: "02",
    title: "The ensemble votes",
    body: "Multiple models score every market — 1X2, over/under, BTTS, double chance, draw-no-bet — then reconcile into one calibrated probability, trained and verified on 27,000+ historical matches.",
  },
  {
    n: "03",
    title: "You see the work",
    body: "Each prediction ships with its model probability, a confidence tier (ELITE / HIGH / MEDIUM / LOW) and a 0–100 data-quality score. Thin data gets labeled thin — it never gets hidden.",
  },
];

export default function HowItWorks({ data }: { data: ShowcaseData }) {
  return (
    <section id="how" className="relative bg-[#0A0F1C] py-[90px] md:py-[130px] overflow-hidden">
      <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
        <div className="grid grid-cols-1 lg:grid-cols-[0.9fr_1.1fr] gap-[56px] lg:gap-[80px] items-start">
          {/* Left — sticky intro + real photo */}
          <div className="lg:sticky lg:top-[120px]">
            <p className="font-mono-data text-[11px] font-semibold uppercase tracking-[0.2em] text-[#BFFF00]/80 mb-[18px]">
              How it works
            </p>
            <h2 className="font-display font-bold text-white text-[34px] md:text-[44px] leading-[1.05] tracking-[-0.02em] mb-[20px]">
              A pipeline, not a tipster&apos;s gut.
            </h2>
            <p className="text-[15px] leading-[1.75] text-white/50 max-w-[420px] mb-[36px]">
              Most prediction sites show you a pick and ask you to trust it.
              ODDLY shows you the probability, the confidence and the quality of
              the data underneath — so you can judge the pick yourself.
            </p>

            <div className="relative rounded-[1.25rem] overflow-hidden border border-white/10 aspect-[4/3] max-w-[440px]">
              <Image
                src={ACTION_PHOTO}
                alt="Football match in action on the pitch"
                fill
                sizes="(max-width: 1024px) 100vw, 440px"
                className="object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0A0F1C]/70 via-transparent to-transparent" />
              <p className="absolute bottom-[14px] left-[16px] font-mono-data text-[10px] uppercase tracking-[0.14em] text-white/60">
                {fmtCount(data.stats.totalFixtures)} matches in the training set
              </p>
            </div>
          </div>

          {/* Right — steps */}
          <ol className="space-y-[16px]">
            {STEPS.map((s) => (
              <li
                key={s.n}
                className="group rounded-[1.25rem] border border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04] hover:border-white/[0.12] transition-all duration-300 p-[28px] md:p-[32px]"
              >
                <div className="flex items-start gap-[20px]">
                  <span className="font-mono-data text-[13px] font-bold text-[#BFFF00]/70 pt-[4px] shrink-0">
                    {s.n}
                  </span>
                  <div>
                    <h3 className="font-display text-[19px] md:text-[21px] font-semibold text-white mb-[8px]">
                      {s.title}
                    </h3>
                    <p className="text-[14px] leading-[1.7] text-white/50">{s.body}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

function fmtCount(n: number): string {
  if (!n) return "27,000+";
  return n.toLocaleString("en-US");
}
