// Prediction-intelligence audit helper: table counts + freshness (read-only).
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const root = path.join(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
(async () => {
  const c = new Client({
    host: process.env.SUPABASE_POOLER_HOST || 'aws-0-eu-west-1.pooler.supabase.com',
    port: 5432,
    user: `postgres.${process.env.SUPABASE_PROJECT_REF || 'xruhvekcowdwocydqnmp'}`,
    password: process.env.SUPABASE_DB_PASSWORD,
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  const q = async (label, sql) => {
    try {
      const r = await c.query(sql);
      console.log(`\n### ${label}`);
      console.log(JSON.stringify(r.rows, null, 1));
    } catch (e) { console.log(`\n### ${label}\nERR: ${e.message}`); }
  };

  await q('counts_exact', `
    SELECT 'predictions' t, count(*) c FROM predictions UNION ALL
    SELECT 'fixtures', count(*) FROM fixtures UNION ALL
    SELECT 'fixtures_pending', count(*) FROM fixtures WHERE status IS NULL OR status='scheduled' UNION ALL
    SELECT 'fixtures_finished', count(*) FROM fixtures WHERE home_score IS NOT NULL UNION ALL
    SELECT 'odds_snapshots', count(*) FROM odds_snapshots UNION ALL
    SELECT 'team_feature_profiles', count(*) FROM team_feature_profiles UNION ALL
    SELECT 'xg_features', count(*) FROM xg_features UNION ALL
    SELECT 'player_appearances', count(*) FROM player_appearances UNION ALL
    SELECT 'player_importance', count(*) FROM player_importance UNION ALL
    SELECT 'team_motivation', count(*) FROM team_motivation UNION ALL
    SELECT 'fixture_congestion', count(*) FROM fixture_congestion UNION ALL
    SELECT 'team_squad_depth', count(*) FROM team_squad_depth UNION ALL
    SELECT 'fixture_injury_features', count(*) FROM fixture_injury_features UNION ALL
    SELECT 'team_injury_features', count(*) FROM team_injury_features UNION ALL
    SELECT 'referee_feature_profiles', count(*) FROM referee_feature_profiles UNION ALL
    SELECT 'team_managers', count(*) FROM team_managers UNION ALL
    SELECT 'daily_tickets', count(*) FROM daily_tickets UNION ALL
    SELECT 'fixture_weather', count(*) FROM fixture_weather UNION ALL
    SELECT 'injury_snapshots', count(*) FROM injury_snapshots UNION ALL
    SELECT 'players', count(*) FROM players UNION ALL
    SELECT 'leagues', count(*) FROM leagues UNION ALL
    SELECT 'teams', count(*) FROM teams UNION ALL
    SELECT 'historical_matches', count(*) FROM historical_matches UNION ALL
    SELECT 'match_features', count(*) FROM match_features UNION ALL
    SELECT 'settlement_events', count(*) FROM settlement_events UNION ALL
    SELECT 'model_predictions', count(*) FROM model_predictions UNION ALL
    SELECT 'prediction_history', count(*) FROM prediction_history UNION ALL
    SELECT 'league_model_params', count(*) FROM league_model_params UNION ALL
    SELECT 'league_model_gates', count(*) FROM league_model_gates UNION ALL
    SELECT 'league_draw_calibration', count(*) FROM league_draw_calibration UNION ALL
    SELECT 'model_weight_config', count(*) FROM model_weight_config UNION ALL
    SELECT 'feature_importance', count(*) FROM feature_importance UNION ALL
    SELECT 'model_performance', count(*) FROM model_performance UNION ALL
    SELECT 'validation_results', count(*) FROM validation_results UNION ALL
    SELECT 'elo_ratings', count(*) FROM elo_ratings UNION ALL
    SELECT 'team_referee_stats', count(*) FROM team_referee_stats UNION ALL
    SELECT 'referee_profiles', count(*) FROM referee_profiles UNION ALL
    SELECT 'player_availability', count(*) FROM player_availability UNION ALL
    SELECT 'player_impact', count(*) FROM player_impact UNION ALL
    SELECT 'team_strengths', count(*) FROM team_strengths UNION ALL
    SELECT 'value_picks', count(*) FROM value_picks UNION ALL
    SELECT 'cron_runs', count(*) FROM cron_runs ORDER BY 1`);

  await q('freshness', `
    SELECT 'fixtures' t, max(updated_at) mx, max(kickoff_time) max_ko FROM fixtures UNION ALL
    SELECT 'predictions', max(created_at), max(settled_at) FROM predictions UNION ALL
    SELECT 'odds_snapshots', max(snapshot_time), max(snapshot_time) FROM odds_snapshots UNION ALL
    SELECT 'team_feature_profiles', max(last_updated), max(created_at) FROM team_feature_profiles UNION ALL
    SELECT 'xg_features', max(match_date), max(fetched_at) FROM xg_features UNION ALL
    SELECT 'player_appearances', max(match_date), max(created_at) FROM player_appearances UNION ALL
    SELECT 'player_importance', max(computed_at), max(computed_at) FROM player_importance UNION ALL
    SELECT 'team_motivation', max(computed_at), max(computed_at) FROM team_motivation UNION ALL
    SELECT 'fixture_congestion', max(computed_at), max(computed_at) FROM fixture_congestion UNION ALL
    SELECT 'team_squad_depth', max(computed_at), max(computed_at) FROM team_squad_depth UNION ALL
    SELECT 'fixture_injury_features', max(snapshot_date), max(created_at) FROM fixture_injury_features UNION ALL
    SELECT 'team_injury_features', max(snapshot_date), max(updated_at) FROM team_injury_features UNION ALL
    SELECT 'referee_feature_profiles', max(last_updated), max(created_at) FROM referee_feature_profiles UNION ALL
    SELECT 'team_managers', max(computed_at), max(computed_at) FROM team_managers UNION ALL
    SELECT 'daily_tickets', max(ticket_date), max(updated_at) FROM daily_tickets UNION ALL
    SELECT 'fixture_weather', max(fetched_at), max(fetched_at) FROM fixture_weather UNION ALL
    SELECT 'injury_snapshots', max(snapshot_date), max(collection_timestamp) FROM injury_snapshots ORDER BY 1`);

  await q('predictions_by_market', `SELECT market, count(*) c, count(result) settled, min(created_at) first, max(created_at) last FROM predictions GROUP BY market ORDER BY c DESC`);
  await q('predictions_by_version', `SELECT model_version, count(*) c, max(created_at) last FROM predictions GROUP BY model_version ORDER BY c DESC LIMIT 15`);
  await q('predictions_result_dist', `SELECT result, count(*) FROM predictions GROUP BY result`);
  await q('predictions_confidence_tier', `SELECT confidence_tier, count(*) FROM predictions GROUP BY confidence_tier`);
  await q('predictions_league', `
    SELECT l.name league, count(*) preds, count(p.result) settled
    FROM predictions p JOIN fixtures f ON f.id=p.fixture_id JOIN leagues l ON l.id=f.league_id
    GROUP BY l.name ORDER BY preds DESC`);
  await q('predictions_accuracy_by_market', `
    SELECT market, count(*) settled, avg(CASE WHEN result IS NULL THEN NULL ELSE 1 END) x FROM predictions WHERE result IS NOT NULL GROUP BY market`);
  await q('cron_runs', `SELECT cron_name, status, started_at, finished_at, details FROM cron_runs ORDER BY started_at DESC LIMIT 25`);
  await q('league_model_params', `SELECT * FROM league_model_params LIMIT 10`);
  await q('model_weight_config', `SELECT * FROM model_weight_config`);
  await q('leagues', `SELECT id, name, country, external_id FROM leagues ORDER BY name`);
  await q('fixtures_by_league_status', `SELECT l.name, f.status, count(*) FROM fixtures f JOIN leagues l ON l.id=f.league_id GROUP BY l.name, f.status ORDER BY 1,2`);
  await q('fixtures_future', `SELECT count(*) upcoming_7d FROM fixtures WHERE kickoff_time > now() AND kickoff_time < now()+interval '7 days' AND (status IS NULL OR status='scheduled')`);
  await q('odds_books', `SELECT bookmaker, count(*) c, max(snapshot_time) last FROM odds_snapshots GROUP BY bookmaker ORDER BY c DESC`);
  await q('odds_markets', `SELECT market, count(*) c FROM odds_snapshots GROUP BY market ORDER BY c DESC`);
  await q('tfp_coverage', `SELECT count(*) teams_total, count(last_updated) with_profile, min(last_updated) oldest, max(last_updated) newest FROM team_feature_profiles`);
  await q('xg_by_league', `SELECT league, count(*) c, max(match_date) latest, min(match_date) earliest FROM xg_features GROUP BY league ORDER BY c DESC`);
  await q('player_app_dates', `SELECT min(match_date) earliest, max(match_date) latest, count(DISTINCT team_name_normalized) teams, count(DISTINCT player_name_normalized) players FROM player_appearances`);
  await q('injury_cov', `SELECT count(*) c, count(DISTINCT team_name) teams, max(snapshot_date) latest, min(snapshot_date) earliest FROM fixture_injury_features`);
  await q('pred_features_sample', `SELECT market, features_used, feature_version FROM predictions WHERE features_used IS NOT NULL ORDER BY created_at DESC LIMIT 5`);
  await q('settlement_events_schema', `SELECT column_name FROM information_schema.columns WHERE table_name='settlement_events' ORDER BY ordinal_position`);
  await c.end();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
