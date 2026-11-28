#!/usr/bin/env node
/**
 * ODDLY — Experiment report generator.
 *
 * Reads data/experiments/registry.jsonl (via scripts/experiments/registry.js)
 * and writes docs/experiments/LATEST-REPORT.md: a champion-vs-challenger
 * table per market for the most recent run of each experiment.
 *
 * Usage: node scripts/experiments/report.js [--out path]
 */

"use strict";

const fs = require("fs");
const path = require("path");
const registry = require("./registry");

const ROOT = path.join(__dirname, "..", "..");
const DEFAULT_OUT = path.join(ROOT, "docs", "experiments", "LATEST-REPORT.md");

const fmtN = (x, d = 4) => (typeof x === "number" && isFinite(x) ? +x.toFixed(d) : x);
const pct = (x, d = 1) => (typeof x === "number" && isFinite(x) ? (x * 100).toFixed(d) + "%" : "—");
const ciStr = (ci) => (Array.isArray(ci) && ci.every((v) => typeof v === "number") ? `[${pct(ci[0])}–${pct(ci[1])}]` : "—");

function metricCells(m) {
  if (!m || typeof m !== "object") return { acc: "—", brier: "—", ll: "—", n: "—" };
  return {
    acc: m.accuracy !== undefined ? `${pct(m.accuracy)} ${ciStr(m.ci95)}` : "—",
    brier: m.brier !== undefined ? fmtN(m.brier) : "—",
    ll: m.logloss !== undefined ? fmtN(m.logloss) : "—",
    n: m.n !== undefined ? m.n : "—",
  };
}

function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outPath = outIdx >= 0 ? args[outIdx + 1] : DEFAULT_OUT;

  const latest = registry.latestByExperiment();
  const all = registry.readAll();
  const summary = registry.summarize();

  // Group latest-run entries by market
  const byMarket = new Map();
  for (const [expId, entries] of latest) {
    for (const e of entries) {
      const mk = e.market || "unknown";
      if (!byMarket.has(mk)) byMarket.set(mk, []);
      byMarket.get(mk).push(e);
    }
  }

  const lines = [];
  lines.push("# ODDLY — Experiment Report (latest runs)");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()} by \`scripts/experiments/report.js\``);
  lines.push(`Registry: \`data/experiments/registry.jsonl\` — ${summary.totalEntries} entries across ${Object.keys(summary.experiments).length} experiment streams.`);
  lines.push("");
  lines.push("Conventions: accuracy = argmax (1X2/multiclass) or 0.5-threshold (binary); Brier = mean-per-class multiclass Brier [0,1] (same convention as `eval-dixon-coles.js`); logloss = multiclass/binary log loss. All evaluations are strict walk-forward — chronological, no shuffling, no future data.");
  lines.push("");

  // Order markets: 1X2 first, then BTTS, OU, calibration extras, leagues, periods
  const marketOrder = ["1X2", "BTTS", "OU2.5", "1X2-calibration", "1X2-qualified", "1X2-leagues", "1X2-periods"];
  const markets = [...byMarket.keys()].sort((a, b) => {
    const ia = marketOrder.indexOf(a), ib = marketOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });

  for (const mk of markets) {
    const entries = byMarket.get(mk).sort((a, b) => {
      // champion first, then by brier asc (lower better) when present
      const ab = (a.metrics && a.metrics.brier) ?? 9;
      const bb = (b.metrics && b.metrics.brier) ?? 9;
      return ab - bb;
    });
    lines.push(`## Market: ${mk}`);
    lines.push("");
    lines.push("| Model | n | Accuracy (95% CI) | Brier | LogLoss | Verdict |");
    lines.push("|---|---|---|---|---|---|");
    for (const e of entries) {
      const c = metricCells(e.metrics);
      const verdict = (e.verdict || "").replace(/\|/g, "\\|");
      lines.push(`| ${e.modelVersion} | ${e.nMatches ?? c.n} | ${c.acc} | ${c.brier} | ${c.ll} | ${verdict} |`);
    }
    lines.push("");
    // per-entry notes / extra detail
    for (const e of entries) {
      const extras = [];
      if (e.notes) extras.push(`Notes: ${e.notes}`);
      if (e.baselineComparison && Object.keys(e.baselineComparison).length) {
        extras.push(`Baseline comparison: \`${JSON.stringify(e.baselineComparison).slice(0, 600)}\``);
      }
      if (e.metrics && (e.metrics.reliabilityBuckets || e.metrics.probabilityBands || e.metrics.qualifiedAccuracy || e.metrics.leagues)) {
        const detail = {};
        for (const k of ["reliabilityBuckets", "probabilityBands", "qualifiedAccuracy", "leagues"]) {
          if (e.metrics[k]) detail[k] = e.metrics[k];
        }
        extras.push(`Detail: \`${JSON.stringify(detail).slice(0, 3000)}\``);
      }
      if (extras.length) {
        lines.push(`### ${e.modelVersion}`);
        lines.push("");
        for (const x of extras) lines.push(`- ${x}`);
        lines.push("");
      }
    }
  }

  // Appendix: all runs
  lines.push("## Run history");
  lines.push("");
  lines.push("| runId | ts | entries | experiments |");
  lines.push("|---|---|---|---|");
  const runMap = registry.runs();
  const expNames = new Set(all.map((e) => e.experimentId));
  for (const [runId, entries2] of runMap) {
    const ts = entries2[0] && entries2[0].ts;
    const exps = [...new Set(entries2.map((e) => e.experimentId))].join(", ");
    lines.push(`| ${runId} | ${ts} | ${entries2.length} | ${exps} |`);
  }
  lines.push("");

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join("\n"));
  console.log(`[report] wrote ${outPath}`);
  console.log(`[report] ${markets.length} markets, ${[...latest.values()].reduce((s, e) => s + e.length, 0)} latest entries, ${runMap.size} runs`);
}

main();
