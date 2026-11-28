#!/usr/bin/env node
/**
 * ODDLY — Experiment registry.
 *
 * Append-only JSONL store at data/experiments/registry.jsonl (data/experiments
 * is gitignored — see .gitignore "data/" generated-artifacts section; the
 * directory itself is not tracked).
 *
 * Each line is one experiment RUN record:
 *   { experimentId, runId, ts, modelVersion, featuresUsed,
 *     trainPeriod, validPeriod, testPeriod, competition, market, nMatches,
 *     metrics: {accuracy, brier, logloss, calibrationBuckets?, ...},
 *     baselineComparison, verdict, notes }
 *
 * One runId groups all entries produced by a single execution of a suite
 * (e.g. run-baseline-suite.js writes champion-1x2, poisson-1x2, baselines…).
 *
 * API:
 *   const reg = require("./registry");
 *   reg.append(entry);            // adds ts if missing, writes one JSONL line
 *   reg.readAll();                // parsed array of all entries
 *   reg.runs();                   // entries grouped by runId
 *   reg.latestByExperiment();     // experimentId -> entries of newest runId
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const REGISTRY_PATH = path.join(ROOT, "data", "experiments", "registry.jsonl");

function ensureDir() {
  fs.mkdirSync(path.dirname(REGISTRY_PATH), { recursive: true });
}

/** Append one entry (or array of entries) to the registry. */
function append(entryOrEntries) {
  ensureDir();
  const entries = Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries];
  const lines = entries.map((e) => {
    const row = { ts: new Date().toISOString(), ...e };
    return JSON.stringify(row);
  });
  fs.appendFileSync(REGISTRY_PATH, lines.join("\n") + "\n");
  return entries.length;
}

/** Read + parse all entries. Tolerates blank lines. */
function readAll() {
  if (!fs.existsSync(REGISTRY_PATH)) return [];
  return fs
    .readFileSync(REGISTRY_PATH, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

/** All entries grouped by runId (insertion order preserved). */
function runs() {
  const all = readAll();
  const map = new Map();
  for (const e of all) {
    const key = e.runId || "__unrun__";
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(e);
  }
  return map;
}

/**
 * For each experimentId, return the entries belonging to its most recent
 * runId (by first-entry ts). Returns Map<experimentId, entries[]>.
 */
function latestByExperiment() {
  const all = readAll();
  // newest runId per experimentId (compare ts of first occurrence)
  const best = new Map(); // experimentId -> {runId, ts}
  for (const e of all) {
    const cur = best.get(e.experimentId);
    if (!cur || e.ts > cur.ts) best.set(e.experimentId, { runId: e.runId, ts: e.ts });
  }
  const out = new Map();
  for (const [expId, { runId }] of best) {
    out.set(expId, all.filter((e) => e.experimentId === expId && e.runId === runId));
  }
  return out;
}

/** Compact summary for CLI/debug. */
function summarize() {
  const all = readAll();
  const byExp = {};
  for (const e of all) {
    byExp[e.experimentId] = byExp[e.experimentId] || { runs: new Set(), entries: 0 };
    byExp[e.experimentId].runs.add(e.runId);
    byExp[e.experimentId].entries++;
  }
  return {
    path: REGISTRY_PATH,
    totalEntries: all.length,
    experiments: Object.fromEntries(
      Object.entries(byExp).map(([k, v]) => [k, { runs: v.runs.size, entries: v.entries }])
    ),
  };
}

module.exports = { REGISTRY_PATH, append, readAll, runs, latestByExperiment, summarize };
