import Image from "next/image";
import type { ShowcaseFixture } from "@/lib/landing-showcase";
import { formatKickoff } from "./format";

function TickerItem({ f }: { f: ShowcaseFixture }) {
  const ko = formatKickoff(f.kickoff);
  return (
    <span className="inline-flex items-center gap-[10px] mx-[22px] whitespace-nowrap">
      {f.league.logo && (
        <Image src={f.league.logo} alt="" width={16} height={16} className="rounded-[3px]" unoptimized />
      )}
      <span className="text-[11px] font-medium text-white/55 uppercase tracking-[0.06em]">
        {f.home.name} <span className="text-white/25">v</span> {f.away.name}
      </span>
      <span className="font-mono-data text-[10px] text-[#BFFF00]/80">{ko.day} {ko.time}</span>
      <span className="text-white/15 ml-[14px]">///</span>
    </span>
  );
}

/** Broadcast-style marquee of real upcoming fixtures. */
export default function FixtureTicker({ fixtures }: { fixtures: ShowcaseFixture[] }) {
  if (!fixtures.length) return null;
  const items = [...fixtures, ...fixtures]; // seamless loop
  return (
    <div className="relative border-y border-white/[0.07] bg-[#0A0F1C]/80 backdrop-blur-sm overflow-hidden">
      <div className="marquee-mask py-[12px]">
        <div className="flex w-max animate-marquee">
          {items.map((f, i) => (
            <TickerItem key={`${f.id}-${i}`} f={f} />
          ))}
        </div>
      </div>
    </div>
  );
}
