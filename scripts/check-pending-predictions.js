const { getPool } = require('./_db');

(async () => {
  const pool = getPool();
  // breakdown of pending predictions by fixture status
  const { rows: breakdown } = await pool.query(`
    select coalesce(f.status,'<no fixture>') as fixture_status, count(*)::int as n
    from predictions p
    left join fixtures f on f.id = p.fixture_id
    where p.result = 'pending'
    group by 1 order by 2 desc
  `);
  console.log('=== PENDING PREDICTIONS BY FIXTURE STATUS ===');
  breakdown.forEach(r => console.log(`  ${r.fixture_status}: ${r.n}`));

  // overall fixture status distribution
  const { rows: fstatus } = await pool.query(`
    select status, count(*)::int as n from fixtures group by 1 order by 2 desc
  `);
  console.log('\n=== FIXTURES BY STATUS ===');
  fstatus.forEach(r => console.log(`  ${r.status}: ${r.n}`));

  // orphans: pending predictions on finished/postponed/cancelled fixtures
  const { rows: orphans } = await pool.query(`
    select f.status, count(*)::int as n,
           count(*) filter (where f.home_score is not null or f.away_score is not null)::int as with_scores
    from predictions p
    join fixtures f on f.id = p.fixture_id
    where p.result = 'pending' and f.status in ('finished','postponed','cancelled','ft','abandoned')
    group by 1 order by 2 desc
  `);
  console.log('\n=== PENDING ON TERMINAL-STATUS FIXTURES ===');
  orphans.forEach(r => console.log(`  ${r.status}: ${r.n} (with scores: ${r.with_scores})`));

  // sample ids of orphans on finished fixtures
  const { rows: sample } = await pool.query(`
    select p.id as prediction_id, p.fixture_id, f.status, f.home_score, f.away_score, f.kickoff_time
    from predictions p join fixtures f on f.id = p.fixture_id
    where p.result = 'pending' and f.status in ('finished','ft')
    order by f.kickoff_time desc nulls last limit 15
  `);
  console.log('\n=== SAMPLE PENDING-ON-FINISHED ===');
  sample.forEach(r => console.log(' ', JSON.stringify(r)));

  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
