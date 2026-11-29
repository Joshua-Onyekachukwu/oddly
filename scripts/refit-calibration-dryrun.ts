// Dry-run the calibration refit against settled predictions (no writes).
// Usage: npx tsx scripts/refit-calibration-dryrun.ts [--days N]
import fs from "fs";
import path from "path";

const env: Record<string, string> = {};
fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8")
  .split("\n")
  .forEach((l) => {
    if (l.startsWith("#") || !l.includes("=")) return;
    const i = l.indexOf("=");
    env[l.substring(0, i).trim()] = l.substring(i + 1).trim().replace(/^"|"$/g, "");
  });
Object.assign(process.env, env);

const daysArg = process.argv.indexOf("--days");
const windowDays = daysArg > -1 ? parseInt(process.argv[daysArg + 1], 10) : undefined;
const dryRun = !process.argv.includes("--live");

async function main() {
  const { adminClient, runCalibrationRefit } = await import(
    "../src/lib/models/calibration-refit"
  );
  const report = await runCalibrationRefit(adminClient(), {
    dryRun,
    windowDays,
  });
  console.log(`mode=${dryRun ? "dry-run" : "LIVE"}`);
  console.log(
    `scanned=${report.settledRowsScanned} keys=${report.keysEvaluated} ` +
      `promoted=${report.keysPromoted} rejected=${report.keysRejected} skipped=${report.keysSkipped}`
  );
  for (const r of report.results) {
    console.log(
      `${r.mapKey.padEnd(10)} n=${String(r.sampleSize).padStart(5)} ` +
        `ll=${Number.isFinite(r.logLoss) ? r.logLoss.toFixed(4) : "  -  "} ` +
        `base=${r.baselineLogLoss != null ? r.baselineLogLoss.toFixed(4) : "  -  "} ` +
        `${r.promoted ? "PROMOTE" : "       "} ${r.reason}`
    );
  }
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});
