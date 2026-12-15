"use strict";

/**
 * Shared football-data.co.uk helpers.
 *
 * Extracted from scripts/scrape-football-data.js so new football-data.co.uk
 * jobs (e.g. scripts/backfill-odds-csv.js) can reuse the league map, CSV
 * fetching/parsing, and team-name normalization without duplicating ~300
 * lines of alias tables. The scraper still carries its own copies; a future
 * cleanup can point it at this module.
 */

const https = require("https");
const http = require("http");

// League mappings: football-data.co.uk code -> our league name.
// `dbName` overrides the leagues.name lookup when the DB spelling differs
// (e.g. Süper Lig is stored as "Super Lig").
const LEAGUE_MAP = {
  // Main leagues
  E0: { name: "Premier League", dbName: "Premier League", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  E1: { name: "Championship", dbName: "Championship", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  E2: { name: "League One", dbName: "League One", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },
  E3: { name: "League Two", dbName: "League Two", country: "England", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },

  // Germany
  D1: { name: "Bundesliga", dbName: "Bundesliga", country: "Germany", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  D2: { name: "2. Bundesliga", dbName: "2. Bundesliga", country: "Germany", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },

  // Spain
  SP1: { name: "La Liga", dbName: "La Liga", country: "Spain", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  SP2: { name: "La Liga 2", dbName: "La Liga 2", country: "Spain", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },

  // Italy
  I1: { name: "Serie A", dbName: "Serie A", country: "Italy", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  I2: { name: "Serie B", dbName: "Serie B", country: "Italy", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },

  // France
  F1: { name: "Ligue 1", dbName: "Ligue 1", country: "France", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920", "1819"] },
  F2: { name: "Ligue 2", dbName: "Ligue 2", country: "France", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },

  // Netherlands
  N1: { name: "Eredivisie", dbName: "Eredivisie", country: "Netherlands", seasons: ["2526", "2425", "2324", "2223", "2122", "2021", "1920"] },

  // Belgium
  B1: { name: "Belgian Pro League", dbName: "Belgian Pro League", country: "Belgium", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },

  // Portugal
  P1: { name: "Primeira Liga", dbName: "Primeira Liga", country: "Portugal", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },

  // Turkey — DB stores this league as "Super Lig" (no umlaut)
  T1: { name: "Süper Lig", dbName: "Super Lig", country: "Turkey", seasons: ["2526", "2425", "2324", "2223", "2122"] },

  // Scotland
  SC0: { name: "Scottish Premiership", dbName: "Scottish Premiership", country: "Scotland", seasons: ["2526", "2425", "2324", "2223", "2122", "2021"] },

  // Extra worldwide leagues (sparse fixture coverage in our DB — only
  // processed if the league + fixtures actually exist)
  ARG1: { name: "Argentine Primera", dbName: "Argentine Primera", country: "Argentina", seasons: ["2526", "2425", "2324"] },
  BRA1: { name: "Brasileirão", dbName: "Brasileirão", country: "Brazil", seasons: ["2526", "2425", "2324"] },
  CHN1: { name: "Chinese Super League", dbName: "Chinese Super League", country: "China", seasons: ["2526", "2425", "2324"] },
  DEN1: { name: "Danish Superliga", dbName: "Danish Superliga", country: "Denmark", seasons: ["2526", "2425", "2324"] },
  FIN1: { name: "Veikkausliiga", dbName: "Veikkausliiga", country: "Finland", seasons: ["2526", "2425"] },
  IRL1: { name: "League of Ireland", dbName: "League of Ireland", country: "Ireland", seasons: ["2526", "2425", "2324"] },
  JPN1: { name: "J1 League", dbName: "J1 League", country: "Japan", seasons: ["2526", "2425", "2324"] },
  MEX1: { name: "Liga MX", dbName: "Liga MX", country: "Mexico", seasons: ["2526", "2425", "2324"] },
  NOR1: { name: "Eliteserien", dbName: "Eliteserien", country: "Norway", seasons: ["2526", "2425", "2324"] },
  POL1: { name: "Ekstraklasa", dbName: "Ekstraklasa", country: "Poland", seasons: ["2526", "2425", "2324"] },
  RUS1: { name: "Russian Premier League", dbName: "Russian Premier League", country: "Russia", seasons: ["2526", "2425", "2324"] },
  SWE1: { name: "Allsvenskan", dbName: "Allsvenskan", country: "Sweden", seasons: ["2526", "2425", "2324"] },
  SWI1: { name: "Swiss Super League", dbName: "Swiss Super League", country: "Switzerland", seasons: ["2526", "2425", "2324"] },
  USA1: { name: "MLS", dbName: "MLS", country: "USA", seasons: ["2526", "2425", "2324"] },
};

const MAIN_URL = "https://www.football-data.co.uk/mmz4281/{season}/{code}.csv";

// football-data.co.uk 1X2 odds column prefixes -> canonical bookmaker names
// used in odds_snapshots.bookmaker (lowercase, matching live-sync writers).
// Max/Avg are not bookmakers but market consensus prices — stored under
// market_max / market_avg so blend analysis can use or exclude them.
const BOOKMAKER_PREFIXES = {
  B365: "bet365",
  BF: "betfair",
  BFE: "betfair_exch",
  BWH: "boylesports",
  PS: "pinnacle",
  WH: "william_hill",
  VC: "vc_bet",
  LB: "ladbrokes",
  SJ: "stanjames",
  "1XB": "1xbet",
  Max: "market_max",
  Avg: "market_avg",
};

function fetchCSV(url) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timeout: ${url}`)), 20000);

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

  const header = lines[0].split(",").map((h) => h.trim().replace(/"/g, ""));

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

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
  // ── Added for odds-backfill pass 2: fd.co.uk short names whose DB
  // canonical_name differs (verified against teams.canonical_name) ──
  "leverkusen": "Bayer Leverkusen",
  "fc koln": "1. Köln",
  "koln": "1. Köln",
  "vallecano": "Rayo Vallecano",
  "sociedad": "Real Sociedad",
  "osasuna": "CA Osasuna",
  "espanol": "Espanyol",
  "santander": "Real Racing Club de Santander",
  "malaga": "Málaga",
  "la coruna": "Deportivo la Coruña",
  "coruna": "Deportivo la Coruña",
  "atalanta": "Atalanta Bc",
  "for sittard": "Fortuna Sittard",
  "nijmegen": "Nec Nijmegen",
  "twente": "Twente Enschede",
  "sp lisbon": "Sporting Lisbon",
  "famalicao": "Famalicão",
  "sp braga": "Braga",
  "braga": "Braga",
  "guimaraes": "Vitória",
  "maritimo": "Cs Maritimo",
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

module.exports = {
  LEAGUE_MAP,
  BOOKMAKER_PREFIXES,
  MAIN_URL,
  fetchCSV,
  parseCSV,
  parseDate,
  normalizeTeamName,
  TEAM_ALIASES,
};
