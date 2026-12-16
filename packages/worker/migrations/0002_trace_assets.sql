CREATE TABLE IF NOT EXISTS trace_assets (
  trace_id TEXT NOT NULL,
  asset_sha256 TEXT NOT NULL,
  PRIMARY KEY (trace_id, asset_sha256)
) STRICT;
CREATE INDEX IF NOT EXISTS trace_assets_sha ON trace_assets (asset_sha256, trace_id);
