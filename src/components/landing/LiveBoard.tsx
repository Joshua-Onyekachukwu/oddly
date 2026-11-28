import Image from "next/image";
import Link from "next/link";
import type { ShowcaseData } from "@/lib/landing-showcase";
import { formatKickoff, marketLabel } from "./format";

function TeamLogo({ team, size = 30 }: { team: { name: string; logo: string | null }; size?: number }) {
  if (team.logo) {
    return (
      <Image
        src={team.logo}
        alt={team.name}
        width={size}
        height={size}
        className="rounded-full shrink-0"
        unoptimized
      />
    );
  }
  return (
    <span
      className="rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center font-display font-bold text-white/60 shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {team.name[0] || "?"}
    </span>
  );
}

export default function LiveBoard({ data }: { data: ShowcaseData }) {
  const pickByFixture = new Map(data.picks.map((p) => [p.fixture.id, p]));
  const rows = data.fixtures.slice(0, 12);

  return (
    <section id="board" className="relative bg-[#0D1321] py-[90px] md:py-[130px] border-y border-white/[0.05]">
      <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
        <div className="flex flex-wrap items-end justify-between gap-[20px] mb-[40px]">
          <div>
            <p className="font-mono-data text-[11px] font-semibold uppercase tracking-[0.2em] text-[#BFFF00]/80 mb-[14px]">
              Live board
            </p>
            <h2 className="font-display font-bold text-white text-[32px] md:text-[44px] leading-[1.05] tracking-[-0.02em]">
              Next {data.stats.fixturesNext72h || "72"} hours of football.
            </h2>
            <p className="mt-[12px] text-[14px] text-white/45 max-w-[520px] leading-relaxed">
              Real fixtures, real kickoff times, real model reads — pulled live
              from the same pipeline that powers the dashboard.
            </p>
          </div>
          <Link
            href="/signup"
            className="group inline-flex items-center gap-[8px] font-display font-semibold text-[14px] rounded-full border border-white/15 text-white/80 hover:text-white hover:border-[#BFFF00]/40 px-[22px] py-[11px] transition-all duration-300"
          >
            Open the dashboard
            <i className="ri-arrow-right-up-line text-[14px] transition-transform duration-300 group-hover:translate-x-[2px] group-hover:-translate-y-[2px]" />
          </Link>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-[1.25rem] border border-white/[0.08] bg-white/[0.02] p-[40px] text-center">
            <p className="font-display text-[16px] text-white/60">Board refreshes every few minutes.</p>
            <p className="text-[13px] text-white/35 mt-[6px]">Check back shortly — or create a free account for alerts.</p>
          </div>
        ) : (
          <div className="rounded-[1.25rem] border border-white/[0.07] bg-[#0A0F1C]/60 overflow-hidden">
            {/* header row */}
            <div className="hidden md:grid grid-cols-[110px_1fr_1.2fr_150px] gap-[16px] px-[20px] py-[12px] border-b border-white/[0.07] font-mono-data text-[10px] uppercase tracking-[0.14em] text-white/30">
              <span>Kickoff UTC</span>
              <span>Match</span>
              <span>League</span>
              <span className="text-right">Model read</span>
            </div>

            <ul className="divide-y divide-white/[0.05]">
              {rows.map((f) => {
                const ko = formatKickoff(f.kickoff);
                const pick = pickByFixture.get(f.id);
                return (
                  <li key={f.id} className="px-[16px] md:px-[20px] py-[14px] hover:bg-white/[0.025] transition-colors duration-200">
                    <div className="grid grid-cols-[1fr_auto] md:grid-cols-[110px_1fr_1.2fr_150px] gap-[10px] md:gap-[16px] items-center">
                      {/* kickoff */}
                      <div className="font-mono-data">
                        <p className="text-[13px] font-semibold text-white/80">{ko.time}</p>
                        <p className="text-[10px] text-white/30 uppercase tracking-[0.1em]">{ko.day}</p>
                      </div>

                      {/* teams */}
                      <div className="flex items-center gap-[10px] min-w-0">
                        <TeamLogo team={f.home} />
                        <span className="text-[13px] font-medium text-white/85 truncate">{f.home.name}</span>
                        <span className="text-white/20 text-[11px] shrink-0">v</span>
                        <TeamLogo team={f.away} />
                        <span className="text-[13px] font-medium text-white/85 truncate">{f.away.name}</span>
                      </div>

                      {/* league */}
                      <div className="hidden md:flex items-center gap-[8px] min-w-0">
                        {f.league.logo && (
                          <Image src={f.league.logo} alt="" width={18} height={18} className="rounded-[4px] shrink-0" unoptimized />
                        )}
                        <span className="text-[12px] text-white/45 truncate">{f.league.name}</span>
                      </div>

                      {/* model read */}
                      <div className="text-right">
                        {pick ? (
                          <span className="inline-flex items-center gap-[6px] font-mono-data text-[11px] text-[#BFFF00]/90">
                            <span className="w-[5px] h-[5px] rounded-full bg-[#BFFF00]" />
                            {marketLabel(pick.market, pick.selection)}
                          </span>
                        ) : (
                          <span className="font-mono-data text-[11px] text-white/25">enriching…</span>
                        )}
                      </div>
                    </div>
                    {/* league on mobile */}
                    <div className="md:hidden mt-[8px] flex items-center gap-[6px]">
                      {f.league.logo && (
                        <Image src={f.league.logo} alt="" width={14} height={14} className="rounded-[3px]" unoptimized />
                      )}
                      <span className="text-[11px] text-white/35">{f.league.name}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
