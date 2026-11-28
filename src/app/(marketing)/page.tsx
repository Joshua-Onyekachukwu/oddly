import Hero from "@/components/landing/Hero";
import FixtureTicker from "@/components/landing/FixtureTicker";
import HowItWorks from "@/components/landing/HowItWorks";
import LiveBoard from "@/components/landing/LiveBoard";
import Honesty from "@/components/landing/Honesty";
import MarketsStrip from "@/components/landing/MarketsStrip";
import ProofBand from "@/components/landing/ProofBand";
import PricingCTA from "@/components/landing/PricingCTA";
import { getShowcaseData } from "@/lib/landing-showcase";

export const dynamic = "force-dynamic";

export default async function Home() {
  // Server-side fetch — real fixtures, leagues, picks, ticket status
  const data = await getShowcaseData();

  return (
    <>
      <Hero data={data} />
      <FixtureTicker fixtures={data.fixtures} />
      <HowItWorks data={data} />
      <LiveBoard data={data} />
      <Honesty data={data} />
      <MarketsStrip data={data} />
      <ProofBand stats={data.stats} />
      <PricingCTA />
    </>
  );
}
