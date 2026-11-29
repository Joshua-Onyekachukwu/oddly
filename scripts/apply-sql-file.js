// One-off: apply a migration SQL file via the Supabase pooler.
// Usage: node scripts/apply-sql-file.js <path-to-sql>
const { Client } = require("pg");
const fs = require("fs");
const path = require("path");

const env = {};
fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8")
  .split("\n")
  .forEach((l) => {
    if (l.startsWith("#") || !l.includes("=")) return;
    const i = l.indexOf("=");
    env[l.substring(0, i).trim()] = l.substring(i + 1).trim().replace(/^"|"$/g, "");
  });

const sqlFile = process.argv[2];
if (!sqlFile) {
  console.error("usage: node scripts/apply-sql-file.js <file.sql>");
  process.exit(1);
}

const host = env.SUPABASE_POOLER_HOST;
const pass = encodeURIComponent(env.SUPABASE_DB_PASSWORD);
const url = `postgresql://postgres.${env.SUPABASE_PROJECT_REF}:${pass}@${host}:5432/postgres`;
const sql = fs.readFileSync(sqlFile, "utf8");

(async () => {
  const c = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  await c.query(sql);
  console.log("applied:", sqlFile);
  await c.end();
})().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
