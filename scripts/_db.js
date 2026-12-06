// Shared helper: parse .env.local and build a pg Pool for the Supabase Postgres DB.
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env.local');
  const env = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[m[1]] = v;
  }
  return env;
}

function getPool() {
  const env = loadEnv();
  const host = env.SUPABASE_POOLER_HOST;
  const password = env.SUPABASE_DB_PASSWORD;
  if (!host || !password) throw new Error('Missing SUPABASE_POOLER_HOST / SUPABASE_DB_PASSWORD in .env.local');
  return new Pool({
    host,
    port: 5432,
    user: 'postgres.xruhvekcowdwocydqnmp',
    database: 'postgres',
    password,
    ssl: { rejectUnauthorized: false },
    max: 3,
  });
}

module.exports = { getPool, loadEnv };
