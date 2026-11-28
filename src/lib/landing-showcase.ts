import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

const supabaseAdmin = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface ShowcaseTeam {
  name: string;
  logo: string | null;
}

export interface ShowcaseFixture {
  id: string;
  kickoff: string;
  home: ShowcaseTeam;
  away: ShowcaseTeam;
  league: { name: string; logo: string | null };
}

export interface ShowcasePick {
  id: string;
  fixture: ShowcaseFixture;
  market: string;
  selection: string;
  odds: number;
  modelProbability: number; // 0..1
  impliedProbability: number; // 0..1
  edge: number; // 0..1
  opportunityScore: number;
  confidenceTier: string;
  riskTier: string;
  modelVersion: string;
  reasoning: string | null;
}

export interface ShowcaseLeague {
  name: string;
  logo: string | null;
}

export interface ShowcaseStats {
  totalFixtures: number;
  totalPredictions: number;
  totalLeagues: number;
  fixturesNext72h: number;
}

export interface ShowcaseData {
  stats: ShowcaseStats;
  leagues: ShowcaseLeague[];
  fixtures: ShowcaseFixture[];
  picks: ShowcasePick[];
  /** true when the Ticket of the Day has legs today; false = abstained */
  ticketActive: boolean;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function teamFrom(raw: unknown): ShowcaseTeam {
  if (raw && typeof raw === "object") {
    const t = raw as Record<string, unknown>;
    const name =
      (typeof t.canonical_name === "string" && t.canonical_name) ||
      (typeof t.name === "string" && t.name) ||
      "TBD";
    return {
      name: titleCase(name),
      logo: typeof t.logo === "string" ? t.logo : null,
    };
  }
  return { name: "TBD", logo: null };
}

function leagueFrom(raw: unknown): { name: string; logo: string | null } {
  if (raw && typeof raw === "object") {
    const l = raw as Record<string, unknown>;
    return {
      name: typeof l.name === "string" ? l.name : "Unknown",
      logo: typeof l.logo === "string" ? l.logo : null,
    };
  }
  return { name: "Unknown", logo: null };
}

function titleCase(s: string): string {
  return s
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

const EMPTY: ShowcaseData = {
  stats: { totalFixtures: 0, totalPredictions: 0, totalLeagues: 0, fixturesNext72h: 0 },
  leagues: [],
  fixtures: [],
  picks: [],
  ticketActive: false,
};

/* ------------------------------------------------------------------ */
/* Fetch                                                               */
/* ------------------------------------------------------------------ */

/**
 * Everything the redesigned marketing page needs, fetched server-side.
 * Never throws — returns empty shells so the page always renders.
 */
export async function getShowcaseData(): Promise<ShowcaseData> {
  try {
    const now = new Date();
    const horizon = new Date(now.getTime() + 72 * 60 * 60 * 1000);

    const [
      fixturesCount,
      predictionsCount,
      leaguesResult,
      fixturesResult,
      recsResult,
    ] = await Promise.all([
      supabaseAdmin
        .from("fixtures")
        .select("id", { count: "exact", head: true }),
      supabaseAdmin
        .from("predictions")
        .select("id", { count: "exact", head: true }),
      supabaseAdmin
        .from("leagues")
        .select("name, logo")
        .eq("is_active", true)
        .order("name", { ascending: true }),
      supabaseAdmin
        .from("fixtures")
        .select(`
          id,
          kickoff_time,
          home_team:teams!fixtures_home_team_id_fkey(canonical_name, logo),
          away_team:teams!fixtures_away_team_id_fkey(canonical_name, logo),
          league:leagues(name, logo)
        `)
        .gte("kickoff_time", now.toISOString())
        .lte("kickoff_time", horizon.toISOString())
        .order("kickoff_time", { ascending: true })
        .limit(30),
      supabaseAdmin
        .from("recommendations")
        .select(`
          id,
          fixture_id,
          market,
          selection,
          bookmaker_odds,
          model_probability,
          edge,
          opportunity_score,
          confidence_tier,
          risk_tier,
          explanation
        `)
        .eq("is_recommended", true)
        .order("opportunity_score", { ascending: false })
        .limit(5),
    ]);

    const leagues: ShowcaseLeague[] = (leaguesResult.data || []).map((l) => ({
      name: l.name,
      logo: l.logo,
    }));

    const fixtures: ShowcaseFixture[] = (fixturesResult.data || []).map((f: any) => ({
      id: f.id,
      kickoff: f.kickoff_time,
      home: teamFrom(f.home_team),
      away: teamFrom(f.away_team),
      league: leagueFrom(f.league),
    }));

    // Resolve recommendation fixtures in one query
    const recFixtureIds = [
      ...new Set((recsResult.data || []).map((r) => r.fixture_id)),
    ];
    const fixtureMap = new Map<string, ShowcaseFixture>();
    if (recFixtureIds.length > 0) {
      const { data: recFixtures } = await supabaseAdmin
        .from("fixtures")
        .select(`
          id,
          kickoff_time,
          home_team:teams!fixtures_home_team_id_fkey(canonical_name, logo),
          away_team:teams!fixtures_away_team_id_fkey(canonical_name, logo),
          league:leagues(name, logo)
        `)
        .in("id", recFixtureIds);
      for (const f of recFixtures || []) {
        fixtureMap.set(f.id, {
          id: f.id,
          kickoff: f.kickoff_time,
          home: teamFrom(f.home_team),
          away: teamFrom(f.away_team),
          league: leagueFrom(f.league),
        });
      }
    }

    const picks: ShowcasePick[] = [];
    for (const r of recsResult.data || []) {
      const fixture = fixtureMap.get(r.fixture_id);
      if (!fixture) continue;
      const odds = Number(r.bookmaker_odds) || 0;
      const modelProbability = Number(r.model_probability) || 0;
      const explanation =
        r.explanation && typeof r.explanation === "object"
          ? (r.explanation as Record<string, unknown>)
          : {};
      picks.push({
        id: r.id,
        fixture,
        market: r.market,
        selection: r.selection,
        odds,
        modelProbability,
        impliedProbability: odds > 0 ? 1 / odds : 0,
        edge: Number(r.edge) || 0,
        opportunityScore: Number(r.opportunity_score) || 0,
        confidenceTier: String(r.confidence_tier || "LOW"),
        riskTier: String(r.risk_tier || "medium"),
        modelVersion: String(explanation.model_version || "ensemble"),
        reasoning:
          typeof explanation.reasoning === "string"
            ? explanation.reasoning
            : null,
      });
      if (picks.length >= 3) break;
    }

    // Ticket of the Day — table exists in prod but is absent from generated
    // types; query defensively. Empty result = the model abstained today.
    let ticketActive = false;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (supabaseAdmin as any)
        .from("daily_tickets")
        .select("id")
        .limit(1);
      ticketActive = Array.isArray(res.data) && res.data.length > 0;
    } catch {
      ticketActive = false;
    }

    return {
      stats: {
        totalFixtures: fixturesCount.count || 0,
        totalPredictions: predictionsCount.count || 0,
        totalLeagues: leagues.length,
        fixturesNext72h: fixtures.length,
      },
      leagues,
      fixtures,
      picks,
      ticketActive,
    };
  } catch {
    return EMPTY;
  }
}
