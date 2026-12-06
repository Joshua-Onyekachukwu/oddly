const { getPool } = require('./_db');

(async () => {
  const pool = getPool();
  const { rows } = await pool.query(`
    SELECT id, name, country, sport, logo, created_at
    FROM leagues ORDER BY name
  `);
  console.log('TOTAL', rows.length);
  const norm = (s) => (s || '').toLowerCase().replace(/[\s\-_.,()'&]+/g, '');
  const groups = new Map();
  for (const r of rows) {
    const n = norm(r.name);
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n).push(r);
  }
  // exact-normalized duplicates
  for (const [n, arr] of groups) {
    if (arr.length > 1) {
      console.log('\nNORMALIZED DUP:', n);
      arr.forEach(r => console.log('  ', JSON.stringify(r)));
    }
  }
  // also list all names sorted for manual eyeball of near-dups
  console.log('\n--- ALL LEAGUES ---');
  rows.forEach(r => console.log(`${r.id} | ${r.name} | country=${r.country} | sport=${r.sport} | logo=${r.logo ? 'yes' : 'no'}`));
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
