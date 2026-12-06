-- ============================================
-- PER-MARKET MARKET-ODDS BLEND WEIGHTS
-- Date: January 2, 2027
--
-- worker/models/meta-ensemble.js blends devigged OPENING odds
-- (odds_snapshots strictly before kickoff — see market-feature.js leakage
-- guards) into model probabilities. Until now a single scalar
-- `market_odds_weight` governed the 1X2 blend and no other market could be
-- blended. `market_odds_weights` (JSONB) maps market key → weight:
--
--   { "1x2": 0.15, "ou": 0.0 }
--
-- Resolution (worker/models/market-feature.js marketOddsWeight):
--   map[market] → market_odds_weight scalar (1X2 back-compat) →
--   per-market default (1x2: 0.15, ou: 0 = no blend).
--
-- Defaults chosen from scripts/analyze-market-blend-live.js on settled
-- predictions: every market had <150 decided samples with odds snapshots,
-- so weights stay at current behavior until more data accumulates.
-- ============================================

ALTER TABLE model_weight_config
  ADD COLUMN IF NOT EXISTS market_odds_weights JSONB;

COMMENT ON COLUMN model_weight_config.market_odds_weights IS
  'Per-market opening-odds blend weights, e.g. {"1x2":0.15,"ou":0}. NULL/missing key → scalar market_odds_weight (1X2) or built-in default.';

UPDATE model_weight_config
SET market_odds_weights = '{"1x2": 0.15, "ou": 0}'::jsonb
WHERE config_name = 'production_v5'
  AND market_odds_weights IS NULL;
