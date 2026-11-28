// One-off repair: relink fixtures that were misassigned via poisoned
// team_aliases, create missing teams, fix aliases, remove a bogus fixture.
const { createClient } = require("@supabase/supabase-js");
const fs = require("fs");
const path = require("path");
const env = {};
fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8").split("\n").forEach((l) => {
  if (l.startsWith("#") || !l.includes("=")) return;
  const i = l.indexOf("=");
  env[l.substring(0, i).trim()] = l.substring(i + 1).trim().replace(/^"|"$/g, "");
});
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
const TSD = "https://www.thesportsdb.com/api/v1/json/123";

const IDS = {
  manUnited: "ebe898c0-d9c2-4781-b728-8e810ee68c7f",
  acMilan: "b1b2c3d4-e5f6-7890-abcd-222222222220",
  gladbach: "0007c777-ba3d-4d58-9b42-ffe0cbfb7633",
};

async function tsdLogo(name) {
  try {
    const r = await fetch(`${TSD}/searchteams.php?t=${encodeURIComponent(name)}&strSport=soccer`);
    const j = await r.json();
    return j?.teams?.[0]?.strBadge || null;
  } catch { return null; }
}

async function ensureTeam(name, leagueId, country, tsdName) {
  const { data: ex } = await sb.from("teams").select("id").ilike("canonical_name", name).limit(1).maybeSingle();
  if (ex) return ex.id;
  const logo = tsdName ? await tsdLogo(tsdName) : null;
  await new Promise((r) => setTimeout(r, 300));
  const { data, error } = await sb.from("teams").insert({
    canonical_name: name, league_id: leagueId, country: country || "", logo,
  }).select("id").single();
  if (error) { console.log("TEAM FAIL", name, error.message); return null; }
  console.log("TEAM +", name, data.id, logo ? "(logo)" : "(no logo)");
  return data.id;
}

(async () => {
  // ── 1. Create missing teams ──────────────────────────────────────────
  const MLS = "a7214139-0690-4fb8-a0b3-e0f3e3deec64";
  const BRA = "d0d5e171-6d24-424c-af02-c4ddd5c2c0cf";
  const L1 = "98aa7e67-bd7c-4223-82d3-a25c7f440537";

  const interMiami = await ensureTeam("Inter Miami", MLS, "USA", "Inter Miami");
  const atleticoMineiro = await ensureTeam("Atlético Mineiro", BRA, "Brazil", "Atletico Mineiro");
  const atleticoParanaense = await ensureTeam("Atlético Paranaense", BRA, "Brazil", "Atletico Paranaense");
  const parisFC = await ensureTeam("Paris FC", L1, "France", "Paris FC");
  await ensureTeam("Real Salt Lake", MLS, "USA", "Real Salt Lake");
  const lafc = await ensureTeam("LAFC", MLS, "USA", "Los Angeles FC");

  // ── 2. Relink misassigned fixtures ──────────────────────────────────
  const relinks = [
    ["a05959de-85f3-407a-85ac-f9527cd0b9b3", { home_team_id: IDS.manUnited }],          // Man City->Man Utd vs Brentford
    ["79f28b8f-43cd-4797-bcc2-1de8bd8f9c55", { away_team_id: IDS.manUnited }],          // Newcastle vs Man City -> vs Man Utd
    ["bf92ee99-d269-4e27-978f-a1cf00517014", { home_team_id: IDS.manUnited }],          // UCL Man City->Man Utd vs RB Leipzig
    ["026a1fa7-9148-41c3-afc6-dd933347ca72", { away_team_id: atleticoParanaense }],     // Mirassol vs Atletico Madrid -> Athletico-PR
    ["ac22db35-62f9-4195-920a-c237553b8320", { home_team_id: atleticoMineiro }],        // Atletico Madrid->Atletico-MG vs Vasco
    ["8440ae9b-35b5-4fa8-b832-64c4ebc5b0d8", { away_team_id: IDS.acMilan }],            // Cagliari vs Inter->AC Milan
    ["6e771100-28d9-4e4f-86a8-d4adb20e056b", { home_team_id: IDS.acMilan }],            // Inter->AC Milan vs Parma
    ["b49c4a5d-7639-4786-b907-5f87a6a93c1d", { away_team_id: IDS.gladbach }],           // Werder vs Dortmund->M'gladbach
    ["458151f0-4b09-4544-82ef-171fa3dfa444", { away_team_id: IDS.gladbach }],           // Leverkusen vs Dortmund->M'gladbach
    ["d0735dfe-6f33-4b51-98de-da6a5ed3e657", { away_team_id: parisFC }],               // Brest vs PSG->Paris FC
    ["ca963978-3e37-4455-81fa-fce330a1b4a3", { home_team_id: parisFC }],               // PSG->Paris FC vs Le Mans
    ["0d01953b-389a-4983-bf7a-1b2c36542ff2", { away_team_id: interMiami }],            // Columbus vs Inter->Inter Miami
    ["011a954e-0000-0000-0000-000000000000", { home_team_id: lafc }],                  // placeholder, real id below
  ];
  // fix LA fixture id (full uuid unknown — look it up)
  const { data: laFx } = await sb.from("fixtures")
    .select("id, home_team:teams!fixtures_home_team_id_fkey(canonical_name)")
    .eq("kickoff_time", "2026-11-29T01:30:00+00:00").limit(5);
  const realLa = (laFx || []).find((f) => f.home_team?.canonical_name === "Los Angeles");
  const finalRelinks = relinks.filter((r) => r[0] !== "011a954e-0000-0000-0000-000000000000");
  if (realLa && lafc) finalRelinks.push([realLa.id, { home_team_id: lafc }]);

  for (const [id, patch] of finalRelinks) {
    const { error } = await sb.from("fixtures").update(patch).eq("id", id);
    console.log(error ? `RELINK FAIL ${id}: ${error.message}` : `RELINK ok ${id.slice(0, 8)}`);
  }

  // ── 3. Delete orphan "Los Angeles" team (only had the LAFC fixture) ──
  const { data: laTeam } = await sb.from("teams").select("id").ilike("canonical_name", "Los Angeles").limit(1).maybeSingle();
  if (laTeam) {
    const { count } = await sb.from("fixtures").select("id", { count: "exact", head: true })
      .or(`home_team_id.eq.${laTeam.id},away_team_id.eq.${laTeam.id}`);
    if (!count) {
      await sb.from("teams").delete().eq("id", laTeam.id);
      console.log("TEAM - orphan 'Los Angeles' deleted");
    }
  }

  // ── 4. Remove bogus friendly fixture (Real Sociedad vs Vancouver in MLS) ──
  const BOGUS = "db59e316-8238-42e1-b297-5ffe5ea16c64";
  await sb.from("predictions").delete().eq("fixture_id", BOGUS);
  await sb.from("odds_snapshots").delete().eq("fixture_id", BOGUS);
  const { error: delErr } = await sb.from("fixtures").delete().eq("id", BOGUS);
  console.log(delErr ? `BOGUS DELETE FAIL: ${delErr.message}` : "BOGUS fixture + preds + odds deleted");

  // ── 5. Fix poisoned aliases ─────────────────────────────────────────
  const aliasFixes = [
    ["manchester united", "Man United"],
    ["inter miami", "Inter Miami"],
    ["milan", "AC Milan"],
    ["borussia monchengladbach", "M'gladbach"],
    ["atletico mineiro", "Atlético Mineiro"],
    ["atletico paranaense", "Atlético Paranaense"],
    ["1. fc köln", "1. Köln"],
    ["paris fc", "Paris FC"],
    ["los angeles fc", "LAFC"],
    ["real salt lake", "Real Salt Lake"],
  ];
  for (const [alias, canon] of aliasFixes) {
    const { data: existing } = await sb.from("team_aliases").select("alias").eq("alias", alias).maybeSingle();
    if (existing) {
      const { error } = await sb.from("team_aliases").update({ canonical_name: canon }).eq("alias", alias);
      console.log(error ? `ALIAS FAIL ${alias}: ${error.message}` : `ALIAS ${alias} -> ${canon}`);
    } else {
      const { error } = await sb.from("team_aliases").insert({ alias, canonical_name: canon, source: "manual-fix" });
      console.log(error ? `ALIAS INSERT FAIL ${alias}: ${error.message}` : `ALIAS + ${alias} -> ${canon}`);
    }
  }
  console.log("DONE");
})();
