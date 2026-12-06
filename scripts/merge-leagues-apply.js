// Merge duplicate league rows. Usage: node scripts/merge-leagues-apply.js [--apply]
const { getPool } = require('./_db');

const DUPS = [
  // canonical (keep) -> duplicate (delete)
  { keep: '3f1bff45-6378-49ef-b4b2-dfef1c11a73a', dup: 'cb5e86ae-f845-42ec-abfe-bd8289062f94', label: 'La Liga 2 (keep) <- LaLiga2' },
];

// All tables with a league_id column (FK constraints + non-FK best-effort).
const TABLES = [
  'fixtures', 'teams', 'league_draw_calibration', 'historical_matches',
  'league_external_ids', 'league_model_gates', 'team_motivation',
  'feature_importance', 'match_features', 'model_performance', 'referee_match_history',
];

(async () => {
  const apply = process.argv.includes('--apply');
  const pool = getPool();
  const client = await pool.connect();
  try {
    for (const { keep, dup, label } of DUPS) {
      console.log(`\n=== ${label} ===`);
      const [k, d] = await Promise.all([
        client.query('select name, country, sport, logo from leagues where id=$1', [keep]),
        client.query('select name, country, sport, logo from leagues where id=$1', [dup]),
      ]);
      if (!k.rows.length || !d.rows.length) { console.log('  SKIP: row missing'); continue; }
      console.log('  keep:', JSON.stringify(k.rows[0]));
      console.log('  dup :', JSON.stringify(d.rows[0]));
      if (k.rows[0].country !== d.rows[0].country || k.rows[0].sport !== d.rows[0].sport) {
        console.log('  SKIP: country/sport mismatch'); continue;
      }
      const moved = {};
      let totalMoved = 0;
      for (const t of TABLES) {
        const { rows } = await client.query(
          `select count(*)::int as c from ${t} where league_id = $1`, [dup]);
        const c = rows[0].c;
        if (c > 0) { moved[t] = c; totalMoved += c; }
      }
      for (const [t, c] of Object.entries(moved)) console.log(`  ${t}: ${c}`);
      console.log(`  total rows to move: ${totalMoved}`);
      if (!apply) { console.log('  DRY RUN (pass --apply to execute)'); continue; }

      await client.query('begin');
      try {
        for (const t of Object.keys(moved)) {
          await client.query(`update ${t} set league_id = $1 where league_id = $2`, [keep, dup]);
        }
        await client.query('delete from leagues where id=$1', [dup]);
        await client.query('commit');
        console.log('  APPLIED: references repointed, dup league row deleted');
      } catch (e) {
        await client.query('rollback');
        throw e;
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
})().catch(e => { console.error(e); process.exit(1); });
