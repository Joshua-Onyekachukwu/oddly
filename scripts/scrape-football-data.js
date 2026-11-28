#!/usr/bin/env node

/**
 * Football-Data.co.uk Scraper
 * 
 * Scrapes FREE CSV data including:
 * - Referee names for every match
 * - Shots (on/off target)
 * - Fouls, corners, yellow/red cards
 * - Half-time results
 * - Betting odds from 10+ bookmakers
 * 
 * Data goes back 25+ seasons (1993/94 to present)
 * Completely free, no API key needed
 */

const https = require("https");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");

// Load env
const env = {};
fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8").split("\n").forEach((l) => {
  if (l.startsWith("#") || !l.includes("=")) return;
  const idx = l.indexOf("=");
  const key = l.substring(0, idx).trim();
  let val = l.substring(idx + 1).trim();
  if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
  env[key] = val;
});

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

// League mappings: football-data.co.uk code -> our league name
const LEAGUE_MAP = {
  // Main leagues
  E0: { name: "Premier League", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  E1: { name: "Championship", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  E2: { name: "League One", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },
  E3: { name: "League Two", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },
  
  // Germany
  D1: { name: "Bundesliga", country: "Germany", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  D2: { name: "2. Bundesliga", country: "Germany", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },
  
  // Spain
  SP1: { name: "La Liga", country: "Spain", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  SP2: { name: "La Liga 2", country: "Spain", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },
  
  // Italy
  I1: { name: "Serie A", country: "Italy", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  I2: { name: "Serie B", country: "Italy", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },
  
  // France
  F1: { name: "Ligue 1", country: "France", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  F2: { name: "Ligue 2", country: "France", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },
  
  // Netherlands
  N1: { name: "Eredivisie", country: "Netherlands", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },
  
  // Belgium
  B1: { name: "Belgian Pro League", country: "Belgium", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },
  
  // Portugal
  P1: { name: "Primeira Liga", country: "Portugal", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },
  
  // Turkey
  T1: { name: "Süper Lig", country: "Turkey", seasons: ["2526", "2425", "2324", "2223", "2122"] },
  
  // Scotland
  SC0: { name: "Scottish Premiership", country: "Scotland", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },
  
  // Extra worldwide leagues
  ARG1: { name: "Argentine Primera", country: "Argentina", seasons: ["2526", "2425", "2324"] },
  BRA1: { name: "Brasileirão", country: "Brazil", seasons: ["2526", "2425", "2324"] },
  CHN1: { name: "Chinese Super League", country: "China", seasons: ["2526", "2425", "2324"] },
  DEN1: { name: "Danish Superliga", country: "Denmark", seasons: ["2526", "2425", "2324"] },
  FIN1: { name: "Veikkausliiga", country: "Finland", seasons: ["2526", "2425"] },
  IRL1: { name: "League of Ireland", country: "Ireland", seasons: ["2526", "2425", "2324"] },
  JPN1: { name: "J1 League", country: "Japan", seasons: ["2526", "2425", "2324"] },
  MEX1: { name: "Liga MX", country: "Mexico", seasons: ["2526", "2425", "2324"] },
  NOR1: { name: "Eliteserien", country: "Norway", seasons: ["2526", "2425", "2324"] },
  POL1: { name: "Ekstraklasa", country: "Poland", seasons: ["2526", "2425", "2324"] },
  RUS1: { name: "Russian Premier League", country: "Russia", seasons: ["2526", "2425", "2324"] },
  SWE1: { name: "Allsvenskan", country: "Sweden", seasons: ["2526", "2425", "2324"] },
  SWI1: { name: "Swiss Super League", country: "Switzerland", seasons: ["2526", "2425", "2324"] },
  USA1: { name: "MLS", country: "USA", seasons: ["2526", "2425", "2324"] },
};

// Base URLs
const MAIN_URL = "https://www.football-data.co.uk/mmz4281/{season}/{code}.csv";
const EXTRA_URL = "https://www.football-data.co.uk/mmz4281/{season}/{code}.csv";

function fetchCSV(url) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timeout: ${url}`)), 15000);
    
    const get = (u) => {
      const client = u.startsWith("https") ? https : http;
      client.get(u, { headers: { "User-Agent": "Mozilla/5.0" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          get(res.headers.location);
          return;
        }
        if (res.statusCode !== 200) {
          clearTimeout(timeout);
          reject(new Error(`HTTP ${res.statusCode}: ${u}`));
          return;
        }
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => { clearTimeout(timeout); resolve(data); });
      }).on("error", (err) => { clearTimeout(timeout); reject(err); });
    };
    get(url);
  });
}

function parseCSV(text) {
  const lines = text.trim().split("\n");
  if (lines.length < 2) return [];
  
  // Parse header
  const header = lines[0].split(",").map((h) => h.trim().replace(/"/g, ""));
  
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    
    // Handle quoted fields with commas
    const values = [];
    let current = "";
    let inQuotes = false;
    for (const char of line) {
      if (char === '"') { inQuotes = !inQuotes; continue; }
      if (char === "," && !inQuotes) { values.push(current.trim()); current = ""; continue; }
      current += char;
    }
    values.push(current.trim());
    
    const row = {};
    header.forEach((h, idx) => { row[h] = values[idx] || ""; });
    rows.push(row);
  }
  return rows;
}

function parseDate(dateStr) {
  if (!dateStr) return null;
  // Format: DD/MM/YYYY or YYYY-MM-DD
  if (dateStr.includes("/")) {
    const [d, m, y] = dateStr.split("/");
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return dateStr;
}

// football-data.co.uk team names -> our canonical_name values.
// Applied before normalization; extend as new leagues are added.
const TEAM_ALIASES = {
  "spurs": "Tottenham",
  "nott'm forest": "nottingham forest",
  "nottm forest": "nottingham forest",
  "west ham": "West Ham United",
  "brighton": "Brighton & Hove Albion",
  "leeds": "leeds united",
  "sheff utd": "Sheffield United",
  "sheffield utd": "Sheffield United",
  "stoke": "Stoke City",
  "swansea": "Swansea City",
  "qpr": "Queens Park Rangers",
  "west brom": "West Bromwich Albion",
  "wolves": "Wolves",
  "man city": "Man City",
  "man united": "Man United",
  "newcastle": "Newcastle",
  "liverpool": "Liverpool",
  "chelsea": "Chelsea",
  "arsenal": "Arsenal",
  "everton": "everton",
  "aston villa": "Aston Villa",
  "bournemouth": "bournemouth",
  "brentford": "Brentford",
  "crystal palace": "crystal palace",
  "fulham": "Fulham",
  "leicester": "Leicester",
  "southampton": "Southampton",
  "watford": "Watford",
  "norwich": "Norwich",
  "ipswich": "ipswich town",
  "sunderland": "sunderland",
  "burnley": "Burnley",
  "coventry": "coventry city",
  "hull": "hull city",
  "middlesbrough": "Middlesbrough",
  "blackburn": "Blackburn Rovers",
  "bolton": "Bolton Wanderers",
  "wigan": "Wigan Athletic",
  "huddersfield": "Huddersfield Town",
  "derby": "Derby County",
  "birmingham": "Birmingham City",
  "bristol city": "Bristol City",
  "cardiff": "Cardiff City",
  "preston": "Preston North End",
  "sheffield wednesday": "Sheffield Wednesday",
  "charlton": "Charlton Athletic",
  "millwall": "Millwall",
  "huddersfield town": "Huddersfield Town",
  "reading": "Reading",
  "wigan athletic": "Wigan Athletic",
  "blackpool": "Blackpool",
  "oldham": "Oldham Athletic",
  "notts county": "Notts County",
  "port vale": "Port Vale",
  "rotherham": "Rotherham United",
  "shrewsbury": "Shrewsbury Town",
  "wycombe": "Wycombe Wanderers",
  "forest green": "Forest Green Rovers",
  "salford": "Salford City",
  "cheltenham": "Cheltenham Town",
  "grimsby": "Grimsby Town",
  "newport": "Newport County",
  "exeter": "Exeter City",
  "bristol rovers": "Bristol Rovers",
  "peterborough": "Peterborough United",
  "cambridge": "Cambridge United",
  "burton": "Burton Albion",
  "lincoln": "Lincoln City",
  "oxford": "Oxford United",
  "cheltenham town": "Cheltenham Town",
  "fleetwood": "Fleetwood Town",
  "morecambe": "Morecambe",
  "accrington": "Accrington Stanley",
  "colchester": "Colchester United",
  "crawley": "Crawley Town",
  "gillingham": "Gillingham",
  "northampton": "Northampton Town",
  "portsmouth": "Portsmouth",
  "barnsley": "Barnsley",
  "bradford": "Bradford City",
  "doncaster": "Doncaster Rovers",
  "luton": "Luton Town",
  "mk dons": "Milton Keynes Dons",
  "milton keynes dons": "Milton Keynes Dons",
  "plymouth": "Plymouth Argyle",
  "swindon": "Swindon Town",
  "walsall": "Walsall",
  "yonk": "Yeovil Town",
  "yeovil": "Yeovil Town",
  "scunthorpe": "Scunthorpe United",
  "crewe": "Crewe Alexandra",
  // Germany (Bundesliga / 2.Bundesliga fd.co.uk names)
  "bayern munich": "Bayern Munich",
  "bayern München": "Bayern Munich",
  "b m gladbach": "Borussia Monchengladbach",
  "b gladbach": "Borussia Monchengladbach",
  "dortmund": "Borussia Dortmund",
  "b leverkusen": "Bayer Leverkusen",
  "ein frankfurt": "Eintracht Frankfurt",
  "f frankfurt": "Eintracht Frankfurt",
  "hamburg": "Hamburger SV",
  "mainz": "Mainz 05",
  "m'gladbach": "Borussia Monchengladbach",
  "stuttgart": "VfB Stuttgart",
  "werder bremen": "Werder Bremen",
  "wolfsburg": "VfL Wolfsburg",
  "heidenheim": "FC Heidenheim",
  "hoffenheim": "TSG Hoffenheim",
  "augsburg": "FC Augsburg",
  "union berlin": "Union Berlin",
  "bochum": "VfL Bochum",
  "darmstadt": "SV Darmstadt 98",
  "st pauli": "FC St. Pauli",
  "holstein kiel": "Holstein Kiel",
  "hertha": "Hertha Berlin",
  "schalke": "FC Schalke 04",
  "hannover": "Hannover 96",
  "nurnberg": "FC Nurnberg",
  "karlsruhe": "Karlsruher SC",
  "paderborn": "SC Paderborn",
  "greuther furth": "Greuther Furth",
  "fortuna dusseldorf": "Fortuna Dusseldorf",
  "hamburger sv": "Hamburger SV",
  "hsv": "Hamburger SV",
  "vfl osnabruck": "VfL Osnabruck",
  "eintracht braunschweig": "Eintracht Braunschweig",
  "preussen munster": "Preussen Munster",
  "dynamo dresden": "Dynamo Dresden",
  "magdeburg": "1. FC Magdeburg",
  "hansa rostock": "Hansa Rostock",
  "hertha bsc": "Hertha Berlin",
  "fortuna koln": "Fortuna Koln",
  "sankt pauli": "FC St. Pauli",
  "vfl bochum": "VfL Bochum",
  "sv sandhausen": "SV Sandhausen",
  "darmstadt 98": "SV Darmstadt 98",
  "eintracht frankfurt": "Eintracht Frankfurt",
  "tsg hoffenheim": "TSG Hoffenheim",
  "fc augsburg": "FC Augsburg",
  "borussia monchengladbach": "Borussia Monchengladbach",
  "bayer leverkusen": "Bayer Leverkusen",
  "borussia dortmund": "Borussia Dortmund",
  "fc bayern munchen": "Bayern Munich",
  "vfb stuttgart": "VfB Stuttgart",
  "sc freiburg": "SC Freiburg",
  "vfl wolfsburg": "VfL Wolfsburg",
  "tsg 1899 hoffenheim": "TSG Hoffenheim",
  // Spain
  "athletic bilbao": "Athletic Club",
  "ath bilbao": "Athletic Club",
  "atletico madrid": "Atletico Madrid",
  "ath madrid": "Atletico Madrid",
  "real madrid": "Real Madrid",
  "barcelona": "Barcelona",
  "betis": "Real Betis",
  "celta vigo": "Celta Vigo",
  "celta": "Celta Vigo",
  "espanyol": "Espanyol",
  "getafe": "Getafe",
  "girona": "Girona",
  "mallorca": "Mallorca",
  "osasuna": "Osasuna",
  "rayo vallecano": "Rayo Vallecano",
  "real sociedad": "Real Sociedad",
  "sevilla": "Sevilla",
  "valencia": "Valencia",
  "villarreal": "Villarreal",
  "alaves": "Alaves",
  "alavés": "Alaves",
  "cadiz": "Cadiz",
  "almeria": "Almeria",
  "las palmas": "Las Palmas",
  "granada": "Granada",
  "valladolid": "Valladolid",
  "leganes": "Leganes",
  "racing santander": "Racing Santander",
  "real zaragoza": "Real Zaragoza",
  "sporting gijon": "Sporting Gijon",
  "oviedo": "Real Oviedo",
  "eibar": "SD Eibar",
  "elche": "Elche CF",
  "malaga": "Malaga",
  "cordoba": "Cordoba",
  "deportivo": "Deportivo La Coruna",
  "deportivo la coruna": "Deportivo La Coruna",
  "huesca": "SD Huesca",
  "numancia": "CD Numancia",
  "burgos": "Burgos CF",
  "mirandes": "Mirandes",
  "salamanca": "UD Salamanca",
  "tenerife": "CD Tenerife",
  "pontevedra": "Pontevedra CF",
  "albacete": "Albacete Balompie",
  "girona fc": "Girona",
  // Italy
  "inter": "Inter",
  "inter milan": "Inter",
  "internazionale": "Inter",
  "milan": "AC Milan",
  "ac milan": "AC Milan",
  "juventus": "Juventus",
  "napoli": "Napoli",
  "roma": "Roma",
  "lazio": "Lazio",
  "atalanta": "Atalanta",
  "fiorentina": "Fiorentina",
  "torino": "Torino",
  "bologna": "Bologna",
  "udinese": "Udinese",
  "genoa": "Genoa",
  "cagliari": "Cagliari",
  "sassuolo": "Sassuolo",
  "empoli": "Empoli",
  "lecce": "Lecce",
  "verona": "Hellas Verona",
  "hellas verona": "Hellas Verona",
  "monza": "Monza",
  "frosinone": "Frosinone",
  "spezia": "Spezia",
  "venezia": "Venezia",
  "salernitana": "Salernitana",
  "cremonese": "Cremonese",
  "torino fc": "Torino",
  "parma": "Parma",
  "como": "Como",
  "brescia": "Brescia",
  "pisa": "Pisa",
  "modena": "Modena",
  "reggiana": "Reggiana",
  "suces": "Carrarese",
  "crotone": "Crotone",
  "benevento": "Benevento",
  "frosinone calcio": "Frosinone",
  // France
  "paris sg": "Paris Saint-Germain",
  "psg": "Paris Saint-Germain",
  "paris saint-germain": "Paris Saint-Germain",
  "lyon": "Olympique Lyonnais",
  "ol lyon": "Olympique Lyonnais",
  "olympique lyon": "Olympique Lyonnais",
  "olympique lyonnais": "Olympique Lyonnais",
  "marseille": "Olympique Marseille",
  "om": "Olympique Marseille",
  "olympique marseille": "Olympique Marseille",
  "monaco": "AS Monaco",
  "as monaco": "AS Monaco",
  "lille": "Lille",
  "nantes": "Nantes",
  "nice": "Nice",
  "rennes": "Rennes",
  "strasbourg": "Strasbourg",
  "toulouse": "Toulouse",
  "reims": "Reims",
  "montpellier": "Montpellier",
  "brest": "Stade Brestois 29",
  "stade brestois": "Stade Brestois 29",
  "lens": "Lens",
  "auxerre": "Auxerre",
  "angers": "Angers",
  "metz": "Metz",
  "le havre": "Le Havre",
  "clermont": "Clermont Foot 63",
  "lorient": "Lorient",
  "saint-etienne": "Saint-Etienne",
  "st etienne": "Saint-Etienne",
  "paris fc": "Paris FC",
  "guingamp": "Guingamp",
  "ajaccio": "Ajaccio",
  "nimes": "Nimes",
  "caen": "Caen",
  "dijon": "Dijon",
  "pau": "Pau FC",
  "sochaux": "Sochaux",
  "boulogne": "Boulogne",
  "sedan": "Sedan",
  "amiens": "Amiens",
  "rouen": "Rouen",
  "metz fc": "Metz",
  "laval": "Laval",
  "annecy": "Annecy",
  "red star": "Red Star",
};

function normalizeTeamName(name) {
  let n = (name || "").toLowerCase().trim();
  n = TEAM_ALIASES[n] ? TEAM_ALIASES[n] : n;
  n = n.toLowerCase();
  n = n.replace(/['’.&]/g, " ").replace(/-/g, " ");
  n = n.replace(/\b(fc|cf|sc|ac|as|ss|cd|ud|rcd|rc|ogc|tsg|vfb|vfl|sv|afc|fk|sk|bk|if|ff|us|ssc|fsv|bsc|tsv|fsv|tsg)\b/g, " ");
  n = n.replace(/\b(sa|de|di|del|la|le|el|los|las|the)\b/g, " ");
  n = n.replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return n;
}

// teamsMap: Map<"leagueId|normName", teamId> plus a global norm->id fallback.
let TEAMS_BY_LEAGUE = new Map();
let TEAMS_GLOBAL = new Map();

function lookupTeam(name, leagueId) {
  const norm = normalizeTeamName(name);
  if (!norm) return null;
  const key = `${leagueId}|${norm}`;
  if (TEAMS_BY_LEAGUE.has(key)) return TEAMS_BY_LEAGUE.get(key);
  return TEAMS_GLOBAL.get(norm) || null;
}

async function getOrCreateLeague(name, country) {
  const { data: existing } = await sb.from("leagues")
    .select("id")
    .ilike("name", name)
    .limit(1)
    .maybeSingle();
  
  if (existing) return existing.id;
  
  const { data: created } = await sb.from("leagues").insert({
    name: name.trim(),
    country: country,
    logo: null,
    is_active: true,
  }).select("id").maybeSingle();
  
  return created?.id || null;
}

// fixtureMap: Map<"homeTeamId|awayTeamId|YYYY-MM-DD", fixtureId> — preloaded
// per league so we never do per-row fixture lookups (PostgREST 1000-row cap
// and per-row latency make that path unusable at 27k+ rows).
// createMissing: when false (default), rows with no matching fixture are
// skipped — prevents duplicate-fixture pollution from name mismatches.
async function storeMatches(rows, leagueId, leagueName, fixtureMap, createMissing) {
  let stored = 0;
  let skipped = 0;
  let oddsStored = 0;
  let statsStored = 0;
  const statsRows = [];
  const fixtureKey = (h, a, d) => `${h}|${a}|${d}`;

  const flushStats = async () => {
    for (let i = 0; i < statsRows.length; i += 200) {
      const chunk = statsRows.slice(i, i + 200);
      try {
        const { error } = await sb.from("match_stats").upsert(chunk, { onConflict: "fixture_id" });
        if (!error) statsStored += chunk.length;
      } catch (e) { /* table might not exist */ }
    }
    statsRows.length = 0;
  };
  
  for (const row of rows) {
    const homeTeam = row.HomeTeam;
    const awayTeam = row.AwayTeam;
    if (!homeTeam || !awayTeam) { skipped++; continue; }
    
    const kickoff = parseDate(row.Date);
    if (!kickoff) { skipped++; continue; }
    
    const time = row.Time || "15:00";
    const kickoffFull = `${kickoff}T${time.length === 5 ? time : "15:00"}:00`;
    
    const homeGoals = row.FTHG ? parseInt(row.FTHG) : null;
    const awayGoals = row.FTAG ? parseInt(row.FTAG) : null;
    const ftResult = row.FTR || null; // H/D/A
    const htHomeGoals = row.HTHG ? parseInt(row.HTHG) : null;
    const htAwayGoals = row.HTAG ? parseInt(row.HTAG) : null;
    const htResult = row.HTR || null;
    
    // Match stats
    const referee = row.Referee || null;
    const homeShots = row.HS ? parseInt(row.HS) : null;
    const awayShots = row.AS ? parseInt(row.AS) : null;
    const homeShotsOnTarget = row.HST ? parseInt(row.HST) : null;
    const awayShotsOnTarget = row.AST ? parseInt(row.AST) : null;
    const homeFouls = row.HF ? parseInt(row.HF) : null;
    const awayFouls = row.AF ? parseInt(row.AF) : null;
    const homeCorners = row.HC ? parseInt(row.HC) : null;
    const awayCorners = row.AC ? parseInt(row.AC) : null;
    const homeYellow = row.HY ? parseInt(row.HY) : null;
    const awayYellow = row.AY ? parseInt(row.AY) : null;
    const homeRed = row.HR ? parseInt(row.HR) : null;
    const awayRed = row.AR ? parseInt(row.AR) : null;
    
    // Ensure teams exist
    const homeTeamId = lookupTeam(homeTeam, leagueId);
    const awayTeamId = lookupTeam(awayTeam, leagueId);
    if (!homeTeamId || !awayTeamId) { skipped++; continue; }
    
    // Match stats — populated for BOTH new and existing fixtures so the
    // football-data.co.uk backfill can fill corners/cards/HT/shots/referee.
    const buildStats = (fixtureId) => ({
      fixture_id: fixtureId,
      referee_name: referee,
      home_shots: homeShots,
      away_shots: awayShots,
      home_shots_on_target: homeShotsOnTarget,
      away_shots_on_target: awayShotsOnTarget,
      home_fouls: homeFouls,
      away_fouls: awayFouls,
      home_corners: homeCorners,
      away_corners: awayCorners,
      home_yellow_cards: homeYellow,
      away_yellow_cards: awayYellow,
      home_red_cards: homeRed,
      away_red_cards: awayRed,
      ht_home_goals: htHomeGoals,
      ht_away_goals: htAwayGoals,
      ht_result: htResult,
      ft_result: ftResult,
    });

    const existingId = fixtureMap.get(fixtureKey(homeTeamId, awayTeamId, kickoff));

    if (existingId) {
      // Fixture exists — backfill match_stats only (odds skipped: historical
      // closing odds would flood odds_snapshots; revisit if needed).
      statsRows.push(buildStats(existingId));
      skipped++;
      continue;
    }

    if (!createMissing) { skipped++; continue; }

    // Insert match
    const { data: fixture } = await sb.from("fixtures").insert({
      home_team_id: homeTeamId,
      away_team_id: awayTeamId,
      league_id: leagueId,
      kickoff_time: kickoffFull,
      status: homeGoals !== null ? "finished" : "scheduled",
      home_score: homeGoals,
      away_score: awayGoals,
      // Store referee and match stats in a metadata column if available
    }).select("id").maybeSingle();
    
    if (!fixture) { skipped++; continue; }
    stored++;
    fixtureMap.set(fixtureKey(homeTeamId, awayTeamId, kickoff), fixture.id);

    // Store match stats
    statsRows.push(buildStats(fixture.id));
    
    // Store odds
    const oddsData = [];
    
    // 1X2 odds from multiple bookmakers
    if (row.B365H) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "Bet365",
        market: "1X2",
        home_odds: parseFloat(row.B365H) || null,
        draw_odds: parseFloat(row.B365D) || null,
        away_odds: parseFloat(row.B365A) || null,
      });
    }
    if (row.BWH) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "bwin",
        market: "1X2",
        home_odds: parseFloat(row.BWH) || null,
        draw_odds: parseFloat(row.BWD) || null,
        away_odds: parseFloat(row.BWA) || null,
      });
    }
    if (row.PSH) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "Pinnacle",
        market: "1X2",
        home_odds: parseFloat(row.PSH) || null,
        draw_odds: parseFloat(row.PSD) || null,
        away_odds: parseFloat(row.PSA) || null,
      });
    }
    if (row.IWCMH) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "William Hill",
        market: "1X2",
        home_odds: parseFloat(row.IWCMH) || null,
        draw_odds: parseFloat(row.IWCMD) || null,
        away_odds: parseFloat(row.IWCMA) || null,
      });
    }
    if (row.VCH) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "VC Bet",
        market: "1X2",
        home_odds: parseFloat(row.VCH) || null,
        draw_odds: parseFloat(row.VCD) || null,
        away_odds: parseFloat(row.VCA) || null,
      });
    }
    
    // Over/Under 2.5 odds
    if (row.B365O25) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "Bet365",
        market: "over_under",
        over_2_5_odds: parseFloat(row.B365O25) || null,
        under_2_5_odds: parseFloat(row.B365U25) || null,
      });
    }
    
    // Asian Handicap
    if (row.BbAHh) {
      oddsData.push({
        fixture_id: fixture.id,
        bookmaker: "Betbrain",
        market: "asian_handicap",
        handicap: parseFloat(row.BbAHh) || null,
        home_odds: parseFloat(row.BbAHh) || null,
        away_odds: parseFloat(row.BbAHa) || null,
      });
    }
    
    // Insert odds
    for (const odds of oddsData) {
      try {
        await sb.from("odds_snapshots").insert(odds);
        oddsStored++;
      } catch (e) {
        // Skip duplicate odds
      }
    }
    
    if (statsRows.length >= 500) await flushStats();
  }

  await flushStats();
  return { stored, skipped, oddsStored, statsStored };
}

async function main() {
  console.log("🔄 Football-Data.co.uk Scraper");
  console.log("━".repeat(50));
  console.log("FREE data: referees, shots, fouls, cards, corners, odds");
  console.log("━".repeat(50));
  
  const targetLeagues = process.argv[2]
    ? process.argv[2].split(",")
    : Object.keys(LEAGUE_MAP);
  
  const targetSeasons = process.argv[3]
    ? process.argv[3].split(",")
    : null;
  
  let totalStored = 0;
  let totalSkipped = 0;
  let totalOdds = 0;
  let totalStats = 0;
  let totalErrors = 0;

  // Load all teams once for in-memory name resolution (canonical_name,
  // not `name` — the teams table schema uses canonical_name).
  {
    const { data: allTeams, error: teamsErr } = await sb
      .from("teams")
      .select("id, canonical_name, league_id");
    if (teamsErr) {
      console.log(`❌ Failed to load teams: ${teamsErr.message}`);
      process.exit(1);
    }
    for (const t of allTeams || []) {
      const norm = normalizeTeamName(t.canonical_name);
      if (!norm) continue;
      TEAMS_BY_LEAGUE.set(`${t.league_id}|${norm}`, t.id);
      if (!TEAMS_GLOBAL.has(norm)) TEAMS_GLOBAL.set(norm, t.id);
    }
    console.log(`Loaded ${allTeams.length} teams for name resolution`);
  }

  // argv[4] === "--create-missing" enables inserting fixtures that don't
  // already exist (default off — backfill mode never creates fixtures).
  const createMissing = process.argv.includes("--create-missing");

  // Load all fixtures for a league into a lookup map (paginated — PostgREST
  // caps at 1000 rows per request).
  async function loadFixtureMap(leagueId) {
    const map = new Map();
    let from = 0;
    for (;;) {
      const { data, error } = await sb
        .from("fixtures")
        .select("id, home_team_id, away_team_id, kickoff_time")
        .eq("league_id", leagueId)
        .range(from, from + 999);
      if (error || !data || data.length === 0) break;
      for (const f of data) {
        const d = (f.kickoff_time || "").slice(0, 10);
        if (!d) continue;
        const key = `${f.home_team_id}|${f.away_team_id}|${d}`;
        if (!map.has(key)) map.set(key, f.id);
      }
      if (data.length < 1000) break;
      from += 1000;
    }
    return map;
  }
  
  for (const code of targetLeagues) {
    const league = LEAGUE_MAP[code];
    if (!league) {
      console.log(`⚠️  Unknown league code: ${code}`);
      continue;
    }
    
    console.log(`\n⚽ ${league.name} (${league.country})...`);
    
    // Get or create league
    const leagueId = await getOrCreateLeague(league.name, league.country);
    if (!leagueId) {
      console.log(`   ⚠️  Could not resolve league "${league.name}" — skipping`);
      continue;
    }

    const fixtureMap = await loadFixtureMap(leagueId);
    console.log(`   ${fixtureMap.size} existing fixtures loaded`);

    const seasons = targetSeasons || league.seasons;
    
    for (const season of seasons) {
      const url = MAIN_URL.replace("{season}", season).replace("{code}", code);
      
      try {
        const csv = await fetchCSV(url);
        const rows = parseCSV(csv);
        
        if (rows.length === 0) {
          console.log(`   Season ${season}: No data`);
          continue;
        }
        
        const result = await storeMatches(rows, leagueId, league.name, fixtureMap, createMissing);
        totalStored += result.stored;
        totalSkipped += result.skipped;
        totalOdds += result.oddsStored;
        totalStats += result.statsStored;
        
        console.log(`   Season ${season}: ${rows.length} rows → ${result.stored} new, ${result.statsStored} stats, ${result.skipped} skipped, ${result.oddsStored} odds`);
      } catch (e) {
        if (e.message.includes("HTTP 404")) {
          // Season not available — skip silently
        } else {
          console.log(`   Season ${season}: ❌ ${e.message}`);
          totalErrors++;
        }
      }
      
      // Rate limit
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  
  console.log("\n━".repeat(50));
  console.log("📊 Summary");
  console.log(`   Matches stored: ${totalStored}`);
  console.log(`   Match stats stored: ${totalStats}`);
  console.log(`   Matches skipped: ${totalSkipped}`);
  console.log(`   Odds stored: ${totalOdds}`);
  console.log(`   Errors: ${totalErrors}`);
  console.log("━".repeat(50));
  
  // Database totals
  const { count: fixtureCount } = await sb.from("fixtures").select("id", { count: "exact", head: true });
  const { count: oddsCount } = await sb.from("odds_snapshots").select("id", { count: "exact", head: true });
  console.log(`\n📊 Database totals: ${fixtureCount} fixtures, ${oddsCount} odds`);
  
  console.log("\n✅ Done! Referee and match stats data stored.");
}

main().catch(console.error);
