import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import { coordsForCountry } from "../src/lib/football/travel";

function loadEnv(): Record<string, string> {
  const envPath = path.join(__dirname, "..", ".env.local");
  const env: Record<string, string> = {};
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    env[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return env;
}

const env = loadEnv();
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!);

async function main() {
  const { data: teams, error } = await sb
    .from("teams")
    .select("id,canonical_name,country,venue_name,venue_lat")
    .is("venue_name", null);
  if (error) throw error;
  let n = 0, skip = 0;
  for (const t of teams || []) {
    const c = coordsForCountry(t.country);
    if (!c) { skip++; continue; }
    const { error: uerr } = await sb
      .from("teams")
      .update({ venue_country: t.country, venue_lat: c.lat, venue_lng: c.lng })
      .eq("id", t.id)
      .is("venue_name", null);
    if (uerr) console.warn("update failed", t.canonical_name, uerr.message);
    else n++;
  }
  console.log("updated", n, "skipped(no centroid)", skip);
  const { count } = await sb.from("teams").select("id", { count: "exact", head: true }).not("venue_lat", "is", null);
  console.log("teams with coords now:", count);
}
main().catch((e) => { console.error(e); process.exit(1); });
