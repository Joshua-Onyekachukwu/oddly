/**
 * ODDLY Derby / Rivalry Flags
 *
 * Curated list of well-known derby fixtures. No DB table — the list is data
 * inside this module. Pairs are stored as UNORDERED normalized-name tuples
 * (keys are outputs of normalizeTeamName, e.g. "real madrid", "bayern munich").
 *
 * isDerbyFixture(homeCanonical, awayCanonical) normalizes both inputs and
 * returns true when the pair appears in DERBY_PAIRS, regardless of venue.
 * Pairs whose teams are absent from the DB simply never match — no error.
 *
 * Scope notes:
 *   - League-agnostic on purpose: cup fixtures between derby rivals count.
 *   - Only confident, widely-recognised derbies are included; lower-league
 *     coverage is minimal (Championship/Scottish/Bundesliga 2 etc.).
 */

import { normalizeTeamName } from "./team-normalizer";

/**
 * DB-name quirks that normalizeTeamName doesn't already cover.
 * Keys/values are already-normalized forms (post-normalizeTeamName).
 */
const DERBY_NAME_ALIASES: Record<string, string> = {
  "sheffield weds": "sheffield wednesday",
  "peterboro": "peterborough united",
  "bristol rvs": "bristol rovers",
};

/**
 * Unordered derby pairs as [normA, normB]. Keep sorted within each pair.
 */
export const DERBY_PAIRS: ReadonlyArray<readonly [string, string]> = [
  // England — Premier League
  ["arsenal", "chelsea"],
  ["arsenal", "tottenham"], // North London derby
  ["liverpool", "everton"], // Merseyside
  ["liverpool", "manchester united"],
  ["manchester city", "manchester united"],
  ["newcastle", "sunderland"],

  // England — Championship
  ["birmingham", "west brom"],
  ["cardiff", "swansea"],
  ["sheffield united", "sheffield wednesday"],

  // Spain — La Liga
  ["atletico madrid", "real madrid"],
  ["barcelona", "real madrid"], // El Clásico
  ["real betis", "sevilla"], // Sevilla derby
  ["athletic bilbao", "real sociedad"], // Basque derby
  ["valencia", "villarreal"], // unofficial but recognised

  // Italy — Serie A
  ["inter", "juventus"],
  ["inter", "milan"],
  ["roma", "lazio"], // Derby della Capitale
  ["juventus", "torino"], // Derby della Mole
  ["genoa", "sampdoria"], // Derby della Lanterna

  // Germany — Bundesliga
  ["bayern munich", "borussia dortmund"],
  ["borussia dortmund", "schalke 04"], // Ruhr derby

  // France — Ligue 1
  ["marseille", "paris saint-germain"], // Le Classique

  // Netherlands — Eredivisie
  ["ajax", "feyenoord"],
  ["ajax", "psv"],
  ["feyenoord", "psv"],

  // Portugal — Primeira Liga
  ["benfica", "sporting lisbon"], // Lisbon derby
  ["porto", "benfica"], // O Clássico
  ["porto", "sporting lisbon"],

  // Brazil — Brasileirão
  ["atletico mineiro", "cruzeiro"], // Clássico Mineiro
  ["flamengo", "fluminense"], // Fla-Flu
  ["santos", "sao paulo"], // San-São

  // Scotland — Premiership
  ["celtic", "rangers"], // Old Firm
  ["hearts", "hibernian"], // Edinburgh derby

  // Belgium — Pro League
  ["anderlecht", "club brugge"],
  ["anderlecht", "st. gilloise"], // Brussels derby

  // Turkey — Süper Lig
  ["fenerbahce", "galatasaray"],
  ["besiktas", "fenerbahce"],
  ["besiktas", "galatasaray"],
];

const PAIR_SET = new Set<string>();
for (const [a, b] of DERBY_PAIRS) {
  PAIR_SET.add(a < b ? `${a}|${b}` : `${b}|${a}`);
}

function derbyKey(name: string): string {
  const n = normalizeTeamName(name);
  return DERBY_NAME_ALIASES[n] || n;
}

/**
 * True when the fixture pairs two recognised derby rivals.
 * Home/away order does not matter; missing teams simply return false.
 */
export function isDerbyFixture(
  homeCanonical: string | null | undefined,
  awayCanonical: string | null | undefined
): boolean {
  const h = derbyKey(homeCanonical || "");
  const a = derbyKey(awayCanonical || "");
  if (!h || !a || h === a) return false;
  const key = h < a ? `${h}|${a}` : `${a}|${h}`;
  return PAIR_SET.has(key);
}
