-- ============================================
-- ODDS_SNAPSHOTS.SOURCE — provenance marker
-- Date: January 4, 2027
--
-- scripts/backfill-odds-csv.js backfills CLOSING 1X2 / O-U 2.5 odds from
-- football-data.co.uk CSVs into odds_snapshots. Those rows are
-- indistinguishable from live-synced odds without a marker, which makes
-- audits and any future "closing vs opening" analysis unreliable.
-- `source` is nullable and ignored by all existing readers/writers.
-- Known values: NULL/'the-odds-api' (live sync), 'football-data-csv'
-- (historical closing odds backfill).
-- ============================================

ALTER TABLE odds_snapshots
  ADD COLUMN IF NOT EXISTS source text;

COMMENT ON COLUMN odds_snapshots.source IS
  'Provenance: NULL/live writers = live odds sync; ''football-data-csv'' = historical closing odds backfilled from football-data.co.uk.';

CREATE INDEX IF NOT EXISTS idx_odds_snapshots_source
  ON odds_snapshots(source)
  WHERE source IS NOT NULL;
