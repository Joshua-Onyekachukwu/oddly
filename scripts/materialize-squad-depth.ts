/**
 * Materialize team_squad_depth — first-team vs bench importance, depth
 * ratio and injury exposure per team.
 *
 * Sources:
 *  - player_importance (team_name + player_name + league, score_0_1)
 *    resolved to teams.id via normalizeTeamName(canonical_name).
 *  - player_appearances (is_starter counts per team/player as the
 *    "recent starts" ranking signal; match_date coverage is stale so all
 *    available history is used — documented degradation).
 *  - player_injury_data (status + legacy 1-10 player_importance) for
 *    injury_exposure; importance falls back to score_0_1 when the player
 *    is in the importance table.
 *
 * Run:
 *   npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/materialize-squad-depth.ts
 */

import * as fs from "fs";
import * as path from "path";
import { createClient } from "@supabase/supabase-js";
import { normalizeTeamName } from "../src/lib/football/team-normalizer";
import { personKey } from "../src/lib/players/importance";
import { computeSquadDepth, SquadInjuryInput, SquadPlayerInput } from "../src/lib/football/squad-depth";

// ─── Team-name helpers ─────────────────────────────────────────────────────
// player_importance.team_name is dirtier than teams.canonical_name
// ("brighton &amp; hove albion", "1.fc koln"). Decode HTML entities before
// normalizing, and fall back to a unique token-subset match for the
// remaining misses. team-normalizer.ts itself is not modified.

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function normTeam(s: string | null | undefined): string {
  return normalizeTeamName(decodeEntities(s || ""));
}

const TEAM_STOP_TOKENS = new Set([
  "fc", "cf", "sc", "sv", "afc", "rcd", "cd", "ud", "ca", "as", "ac", "ss",
  "club", "de", "del", "la", "el", "the", "cf", "se", "sk", "nk", "tsg",
]);

/** Significant lowercase tokens of a normalized team name. */
function teamTokens(norm: string): Set<string> {
  return new Set(
    norm
      .split(" ")
      .filter((t) => t && !TEAM_STOP_TOKENS.has(t) && !/^\d+$/.test(t) && t.length > 1)
  );
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

// ─── Env / Supabase ────────────────────────────────────────────────────────

function loadEnv(): Record<string, string> {
  const envPath = path.join(__dirname, "..", ".env.local");
  const env: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return env;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[t.slice(0, i).trim()] = v;
  }
  return env;
}

const env = loadEnv();
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

async function fetchAll(table: string, select: string, pageSize = 1000): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase.from(table).select(select).range(from, from + pageSize - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < pageSize) break;
  }
  return out;
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
  console.log("=== Materialize team_squad_depth ===");

  const teams = await fetchAll("teams", "id, canonical_name, league_id");
  // normalized canonical name -> team id (first wins; collisions logged)
  const teamByNorm = new Map<string, string>();
  let collisions = 0;
  for (const t of teams) {
    const key = normTeam(t.canonical_name);
    if (!key || !t.id) continue;
    if (teamByNorm.has(key)) collisions += 1;
    else teamByNorm.set(key, t.id);
  }
  console.log(`${teams.length} teams, ${teamByNorm.size} normalized names (${collisions} collisions)`);

  // player_importance -> per normalized-team player list.
  const importanceRows = await fetchAll(
    "player_importance",
    "team_name, player_name, league, score_0_1, score_1_10"
  );
  console.log(`${importanceRows.length} player_importance rows`);

  // importance lookup: normTeam|personKey -> best score_0_1 (for injury fallback)
  const impByKey = new Map<string, number>();
  const playersByTeam = new Map<string, SquadPlayerInput[]>();
  for (const r of importanceRows) {
    const tNorm = normTeam(r.team_name);
    const pKey = personKey(r.player_name);
    if (!tNorm || !pKey) continue;
    const imp = Math.min(1, Math.max(0, Number(r.score_0_1) || 0));
    const mapKey = `${tNorm}|${pKey}`;
    if (!impByKey.has(mapKey) || imp > (impByKey.get(mapKey) ?? 0)) impByKey.set(mapKey, imp);
    const arr = playersByTeam.get(tNorm) || [];
    arr.push({ playerKey: pKey, displayName: r.player_name, importance01: imp });
    playersByTeam.set(tNorm, arr);
  }

  // Token sets of every canonical team, for the unique-subset fallback.
  const canonTokens = new Map<string, { teamId: string; tokens: Set<string> }>();
  for (const t of teams) {
    const key = normTeam(t.canonical_name);
    if (!key || !t.id || canonTokens.has(t.id)) continue;
    canonTokens.set(t.id, { teamId: t.id, tokens: teamTokens(key) });
  }

  // Resolve normalized team names to team ids: exact normalized match
  // first, then a UNIQUE token-subset candidate (either direction).
  const teamIdByNorm = new Map<string, string>();
  let fallbackMatches = 0;
  for (const norm of playersByTeam.keys()) {
    const id = teamByNorm.get(norm);
    if (id) {
      teamIdByNorm.set(norm, id);
      continue;
    }
    const impTokens = teamTokens(norm);
    if (impTokens.size === 0) continue;
    const candidates = new Set<string>();
    for (const c of canonTokens.values()) {
      if (c.tokens.size === 0) continue;
      if (isSubset(c.tokens, impTokens) || isSubset(impTokens, c.tokens)) {
        candidates.add(c.teamId);
      }
    }
    if (candidates.size === 1) {
      teamIdByNorm.set(norm, [...candidates][0]);
      fallbackMatches += 1;
    }
  }
  const unresolvedTeams = [...playersByTeam.keys()].filter((k) => !teamIdByNorm.has(k)).length;
  console.log(
    `${playersByTeam.size} importance teams; resolved=${teamIdByNorm.size} ` +
      `(${fallbackMatches} via token-subset fallback), unresolved=${unresolvedTeams}`
  );
  if (unresolvedTeams > 0) {
    const sample = [...playersByTeam.keys()].filter((k) => !teamIdByNorm.has(k)).slice(0, 10);
    console.log(`  unresolved sample: ${sample.join(", ")}`);
  }

  // Recent starts per (team_id, player_key) from player_appearances.
  const startsByTeamPlayer = new Map<string, number>(); // `${teamId}|${pKey}` -> starts
  const appearanceRows = await fetchAll(
    "player_appearances",
    "team_id, player_name, player_name_normalized, is_starter, match_date"
  );
  console.log(`${appearanceRows.length} player_appearances rows scanned`);
  for (const a of appearanceRows) {
    if (!a.team_id || !a.is_starter) continue;
    const pKey = a.player_name_normalized || personKey(a.player_name || "");
    if (!pKey) continue;
    const k = `${a.team_id}|${pKey}`;
    startsByTeamPlayer.set(k, (startsByTeamPlayer.get(k) || 0) + 1);
  }

  // Injuries per normalized team.
  const injuries = await fetchAll(
    "player_injury_data",
    "team_name, player_name, status, player_importance, expected_return"
  );
  console.log(`${injuries.length} player_injury_data rows`);
  const injuriesByTeam = new Map<string, SquadInjuryInput[]>();
  for (const inj of injuries) {
    const tNorm = normTeam(inj.team_name);
    const pKey = personKey(inj.player_name);
    if (!tNorm || !pKey) continue;
    const legacyImp = Number(inj.player_importance);
    const arr = injuriesByTeam.get(tNorm) || [];
    arr.push({
      playerKey: pKey,
      status: inj.status,
      importance01:
        impByKey.get(`${tNorm}|${pKey}`) ??
        (Number.isFinite(legacyImp) ? Math.min(1, Math.max(0, legacyImp / 10)) : null),
    });
    injuriesByTeam.set(tNorm, arr);
  }

  // Merge per-normalized-name buckets into per-team_id buckets (two dirty
  // name variants can resolve to the same team).
  const playersByTeamId = new Map<string, SquadPlayerInput[]>();
  const injuriesByTeamId = new Map<string, SquadInjuryInput[]>();
  for (const [tNorm, players] of playersByTeam) {
    const teamId = teamIdByNorm.get(tNorm);
    if (!teamId) continue;
    const arr = playersByTeamId.get(teamId) || [];
    arr.push(...players);
    playersByTeamId.set(teamId, arr);
    const inj = injuriesByTeam.get(tNorm);
    if (inj) {
      const iarr = injuriesByTeamId.get(teamId) || [];
      iarr.push(...inj);
      injuriesByTeamId.set(teamId, iarr);
    }
  }

  // Build + upsert rows for every resolved team.
  const nowISO = new Date().toISOString();
  const rows: any[] = [];
  let withStarts = 0;
  for (const [teamId, players] of playersByTeamId) {
    // Attach recent starts.
    const withStartsFlag = players.some((p) => (startsByTeamPlayer.get(`${teamId}|${p.playerKey}`) ?? 0) > 0);
    if (withStartsFlag) withStarts += 1;
    const enriched = players.map((p) => ({
      ...p,
      recentStarts: startsByTeamPlayer.get(`${teamId}|${p.playerKey}`) ?? 0,
    }));
    const res = computeSquadDepth(enriched, injuriesByTeamId.get(teamId) || []);
    rows.push({
      team_id: teamId,
      top11_importance: res.top11Importance,
      bench_importance: res.benchImportance,
      depth_ratio: res.depthRatio,
      injury_exposure: res.injuryExposure,
      squad_size: res.squadSize,
      computed_at: nowISO,
    });
  }

  console.log(`computed depth for ${rows.length} teams (${withStarts} with start data)`);
  const BATCH = 200;
  for (let i = 0; i < rows.length; i += BATCH) {
    const { error } = await supabase
      .from("team_squad_depth")
      .upsert(rows.slice(i, i + BATCH), { onConflict: "team_id" });
    if (error) throw new Error(`upsert failed: ${error.message}`);
  }
  console.log(`Done. upserted=${rows.length}`);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
