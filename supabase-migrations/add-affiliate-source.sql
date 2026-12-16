-- アフィタウン等のアフィリエイト経由フラグ
-- 実行: Supabase SQL Editor で手動実行（デプロイ前に適用すること）

ALTER TABLE survey_responses
  ADD COLUMN IF NOT EXISTS affiliate_source TEXT;

CREATE INDEX IF NOT EXISTS idx_survey_responses_affiliate_source
  ON survey_responses(affiliate_source)
  WHERE affiliate_source IS NOT NULL;

COMMENT ON COLUMN survey_responses.affiliate_source IS
  'アフィリエイト流入元（例: affitown）。入稿URLの ?from= から保存。';
