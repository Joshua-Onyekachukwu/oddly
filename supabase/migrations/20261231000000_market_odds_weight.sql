-- ============================================
-- MARKET ODDS BLEND WEIGHT
-- Date: December 31, 2026
--
-- worker/models/meta-ensemble.js blends devigged OPENING odds
-- (odds_snapshots strictly before kickoff, see worker/models/market-feature.js
-- leakage guards) into the 1X2 output at weight `market_odds_weight`.
-- The column was referenced in code but never created, so the blend always
-- fell back to DEFAULT_MARKET_ODDS_WEIGHT (0.15). This makes the weight an
-- explicit, tunable config on the production weight row.
-- ============================================

ALTER TABLE model_weight_config
  ADD COLUMN IF NOT EXISTS market_odds_weight numeric;

COMMENT ON COLUMN model_weight_config.market_odds_weight IS
  'Convex blend weight (0..1) for opening-odds implied 1X2 probabilities. NULL → worker default 0.15.';

-- Pin the production config to the documented conservative default so the
-- value is visible/tunable rather than implicit.
UPDATE model_weight_config
SET market_odds_weight = 0.15
WHERE config_name = 'production_v5'
  AND market_odds_weight IS NULL;
