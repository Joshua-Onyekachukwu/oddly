// Verify upcoming fixtures against ESPN scoreboards — flags team-pair
// mismatches caused by poisoned team_aliases (e.g. "Manchester United" -> Man City).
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

const SLUG = {
  "Premier League": "eng.1", "La Liga": "esp.1", "Bundesliga": "ger.1",
  "Serie A": "ita.1", "Ligue 1": "fra.1", "Eredivisie": "ned.1",
  "Primeira Liga": "por.1", "Brasileirão": "bra.1", "MLS": "usa.1",
  "Champions League": "uefa.champions",
};

// ESPN displayName -> our canonical_name equivalence classes.
// Both sides are normalized (lowercase, punctuation stripped) before lookup.
const ALIAS = {
  "manchester united": "man united", "man utd": "man united",
  "manchester city": "man city",
  "newcastle united": "newcastle", "wolverhampton wanderers": "wolves",
  "tottenham hotspur": "tottenham", "inter": "inter milan", "internazionale": "inter milan",
  "ac milan": "ac milan", "milan": "ac milan",
  "ssc napoli": "napoli", "as roma": "as roma", "roma": "as roma",
  "atalanta": "atalanta bc",
  "hellas verona": "hellas verona",
  "athletic club": "athletic bilbao", "athletic bilbao": "athletic bilbao",
  "atletico madrid": "atletico madrid",
  "psg": "paris saint-germain", "paris saint germain": "paris saint-germain",
  "losc lille": "lille", "ogc nice": "nice", "olympique lyon": "olympique lyonnais",
  "olympique lyonnais": "olympique lyonnais", "stade brestois": "stade brestois 29",
  "stade brestois 29": "stade brestois 29", "le havre ac": "le havre",
  "rc lens": "lens", "stade rennais": "rennes", "fc metz": "metz",
  "clermont foot": "clermont foot 63", "saint etienne": "saint-etienne",
  "bayern munchen": "bayern munich", "fc bayern munchen": "bayern munich",
  "bayern": "bayern munich", "bayer 04 leverkusen": "bayer leverkusen",
  "bayer leverkusen": "bayer leverkusen", "rb leipzig": "rb leipzig",
  "borussia dortmund": "borussia dortmund", "bvb": "borussia dortmund",
  "borussia monchengladbach": "m'gladbach", "m gladbach": "m'gladbach",
  "b m gladbach": "m'gladbach", "m'gladbach": "m'gladbach",
  "fc koln": "1. köln", "1 fc koln": "1. köln", "1. koln": "1. köln",
  "hamburger sv": "hamburger sv", "hsv": "hamburger sv",
  "sv werder bremen": "werder bremen", "werder bremen": "werder bremen",
  "fc schalke 04": "schalke 04", "mainz 05": "fsv mainz 05",
  "fsv mainz 05": "fsv mainz 05", "tsg hoffenheim": "tsg hoffenheim",
  "sc freiburg": "freiburg", "vfl wolfsburg": "vfl wolfsburg",
  "sc paderborn": "paderborn", "fc augsburg": "augsburg",
  "athletico pr": "atletico paranaense", "athletico-paranaense": "atletico paranaense",
  "athletico mg": "atletico mineiro", "atletico-mg": "atletico mineiro",
  "atletico mineiro": "atletico mineiro",
  "red bull bragantino": "bragantino-sp", "bragantino sp": "bragantino-sp",
  "red bull bragantino sp": "bragantino-sp",
  "inter miami cf": "inter miami", "inter miami": "inter miami",
  "los angeles galaxy": "la galaxy", "la galaxy": "la galaxy",
  "los angeles fc": "la fc", "lafc": "la fc", "los angeles": "la fc",
  "charlotte fc": "charlotte", "chicago fire fc": "chicago fire",
  "houston dynamo": "houston dynamo", "san jose earthquakes": "san jose earthquakes",
  "philadelphia union": "philadelphia union",
  "new england revolution": "new england revolution",
  "cincinnati": "cincinnati", "nashville sc": "nashville", "nashville": "nashville",
  "nashville soccer club": "nashville", "columbus crew": "columbus crew",
  "columbus crew sc": "columbus crew", "st louis city sc": "st. louis city",
  "st louis city": "st. louis city", "vancouver whitecaps fc": "vancouver whitecaps",
  "vancouver whitecaps": "vancouver whitecaps", "dallas": "dallas", "fc dallas": "dallas",
  "real salt lake rsl": "real salt lake", "real salt lake": "real salt lake",
  "sporting cp": "sporting lisbon", "sl benfica": "benfica", "fc porto": "porto",
  "sc braga": "braga", "sporting braga": "braga", "estoril praia": "estoril",
  "vitoria de guimaraes": "vitoria", "vitoria sc": "vitoria", "vitoria": "vitoria",
  "famaliçao": "famalicão", "famaliacao": "famalicão", "cs maritimo": "cs maritimo",
  "estrela amadora": "estrela", "fenerbahce": "fenerbahce", "fenerbahçe": "fenerbahce",
  "club bruges": "club brugge", "slavia prague": "slavia praha",
  "shakhtar": "shakhtar donetsk", "lask linz": "lask", "viking": "viking fk",
  "feyenoord rotterdam": "feyenoord", "sabah": "sabah fk",
  "bodoglimt": "bodø/glimt", "bodo glimt": "bodø/glimt", "bodo/glimt": "bodø/glimt",
  "fc utrecht": "utrecht", "sc telstar": "telstar", "fc groningen": "groningen",
  "fc twente": "twente enschede", "ado den haag": "ado den haag",
  "nec": "nec nijmegen", "nec nijmegen": "nec nijmegen",
  "psv": "psv eindhoven", "psv eindhoven": "psv eindhoven",
  "az alkmaar": "az alkmaar", "willem ii": "willem ii",
  "gremio": "gremio", "sao paulo": "sao paulo", "corinthians": "corinthians",
  "fortaleza ec": "fortaleza", "atletico paranaense": "atletico paranaense",
  "goias": "goias", "goias esporte clube": "goias",
  "sport recife": "sport recife", "sport": "sport recife",
  "cuiaba": "cuiaba", "vasco da gama": "vasco da gama",
  "cruzeiro": "cruzeiro", "fluminense": "fluminense",
  "saopaulo": "sao paulo", "palmeiras": "palmeiras", "bahia": "bahia",
  "bragantino": "bragantino-sp", "red bull bragantino": "bragantino-sp",
  "grêmio": "gremio", "internacional": "internacional",
  "vitoria": "vitoria", "vitória": "vitoria",
};
function norm(n) {
  let s = (n || "").toLowerCase().trim();
  s = s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  s = s.replace(/[.'’\-]/g, " ").replace(/\s+/g, " ").trim();
  return ALIAS[s] || s;
}
async function getJson(u) {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(u); return await r.json(); }
    catch (e) { await new Promise((r) => setTimeout(r, 1500)); }
  }
  return null;
}
const dateStr = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
(async () => {
  const { data: fixtures } = await sb.from("fixtures")
    .select("id,league_id,kickoff_time,home_team:teams!fixtures_home_team_id_fkey(canonical_name),away_team:teams!fixtures_away_team_id_fkey(canonical_name),leagues(name)")
    .eq("status", "scheduled").gte("kickoff_time", "2026-11-27").order("kickoff_time");
  const boardCache = {};
  async function board(slug, date) {
    const key = slug + date;
    if (boardCache[key]) return boardCache[key];
    const j = await getJson(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard?dates=${date}`);
    boardCache[key] = j || { events: [] };
    await new Promise((r) => setTimeout(r, 250));
    return boardCache[key];
  }
  const mism = [];
  for (const f of fixtures || []) {
    const league = f.leagues?.name;
    const slug = SLUG[league];
    if (!slug) { mism.push({ f, reason: "no-slug", league }); continue; }
    const d = new Date(f.kickoff_time);
    let events = [];
    for (const off of [0, -1, 1]) {
      const dd = new Date(d.getTime() + off * 864e5);
      const j = await board(slug, dateStr(dd));
      events.push(...(j.events || []));
    }
    const hn = norm(f.home_team?.canonical_name);
    const an = norm(f.away_team?.canonical_name);
    let found = false, rev = false;
    for (const e of events) {
      const c = e.competitions?.[0]; if (!c) continue;
      const eh = norm(c.competitors?.find((x) => x.homeAway === "home")?.team?.displayName);
      const ea = norm(c.competitors?.find((x) => x.homeAway === "away")?.team?.displayName);
      if (eh === hn && ea === an) found = true;
      if (eh === an && ea === hn) rev = true;
    }
    if (!found) mism.push({ f, reason: rev ? "reversed" : "not-found", hn, an, league, date: f.kickoff_time.slice(0, 10) });
  }
  console.log("MISMATCHES:", mism.length, "of", (fixtures || []).length);
  for (const m of mism)
    console.log(JSON.stringify({ id: m.f.id, kickoff: m.f.kickoff_time?.slice(0, 16), league: m.league, home: m.f.home_team?.canonical_name, away: m.f.away_team?.canonical_name, hn: m.hn, an: m.an, reason: m.reason, date: m.date }));
})();
