/**
 * One-off backfill: pull final scores for ALL non-terminal fixtures from
 * the ESPN scoreboard API (see src/lib/sync/results.ts) so pending
 * predictions can settle.
 *
 * The window is derived from the fixtures table itself — earliest
 * non-finished kickoff → now — so it covers whatever gap exists without
 * fetching empty dates. ESPN dates are only requested for UTC dates that
 * actually contain one of our fixtures (±1 day TZ buffer), ~300ms apart.
 *
 * Run:
 *   npx ts-node --transpile-only -r tsconfig-paths/register \
 *     scripts/backfill-results.ts [--from 2026-11-01] [--to 2026-11-28] [--dry-run]
 */

import * as fs from "fs";
import * as path from "path";

// Load .env.local before importing modules that read process.env at load time.
const envPath = path.resolve(__dirname, "../.env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    if (line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

import { createClient } from "@supabase/supabase-js";
import { syncRecentResults } from "../src/lib/sync/results";

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  let from = arg("--from");
  const to = arg("--to");

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  if (!from) {
    // Earliest kickoff among fixtures still awaiting a result, minus 1 day.
    const { data, error } = await supabase
      .from("fixtures")
      .select("kickoff_time")
      .in("status", ["scheduled", "live", "halftime", "postponed"])
      .order("kickoff_time", { ascending: true })
      .limit(1);
    if (error) throw new Error(`fixtures query failed: ${error.message}`);
    if (!data || data.length === 0) {
      console.log("No non-terminal fixtures — nothing to backfill.");
      return;
    }
    from = new Date(
      new Date(data[0].kickoff_time).getTime() - 24 * 60 * 60 * 1000
    )
      .toISOString()
      .slice(0, 10);
  }

  console.log(
    `[BACKFILL] Syncing results ${from} → ${to || "now"}${dryRun ? " (DRY RUN)" : ""}`
  );

  const stats = await syncRecentResults({ from, to, dryRun });

  console.log("\n═══ BACKFILL SUMMARY ═══");
  console.log(JSON.stringify(stats, null, 2));

  if (stats.unmatchedFixtureIds.length > 0) {
    console.log("\nUnmatched fixture ids (still pending — likely friendlies or uncovered leagues):");
    console.log(stats.unmatchedFixtureIds.join("\n"));
  }
  if (stats.errors.length > 0) {
    console.log("\nErrors / warnings:");
    stats.errors.forEach((e) => console.log(" -", e));
  }
}

main().catch((err) => {
  console.error("Backfill failed:", err);
  process.exit(1);
});
