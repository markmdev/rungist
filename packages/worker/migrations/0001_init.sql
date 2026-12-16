CREATE TABLE traces (
  id TEXT PRIMARY KEY,
  root_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  sessions_json TEXT NOT NULL,
  repo_url TEXT,
  step_count INTEGER NOT NULL,
  checkpoint_count INTEGER NOT NULL,
  commit_count INTEGER NOT NULL,
  fresh_input_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  primary_asset TEXT,
  listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
  manage_token_hash TEXT NOT NULL,
  received_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;
CREATE INDEX traces_featured ON traces (received_at DESC, id) WHERE listed = 1 AND deleted_at IS NULL;

CREATE TABLE rate_limits (
  ip_hash TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, bucket)
) STRICT;
CREATE INDEX rate_limits_bucket ON rate_limits (bucket);

CREATE TABLE storage_usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_bytes INTEGER NOT NULL CHECK (total_bytes >= 0)
) STRICT;
INSERT INTO storage_usage (id, total_bytes) VALUES (1, 0);

CREATE TABLE storage_objects (
  object_key TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL CHECK (bytes > 0)
) STRICT;
CREATE TRIGGER charge_storage AFTER INSERT ON storage_objects BEGIN
  UPDATE storage_usage SET total_bytes = total_bytes + NEW.bytes WHERE id = 1;
END;
CREATE TRIGGER release_storage AFTER DELETE ON storage_objects BEGIN
  UPDATE storage_usage SET total_bytes = total_bytes - OLD.bytes WHERE id = 1;
END;

CREATE TABLE IF NOT EXISTS trace_assets (
  trace_id TEXT NOT NULL,
  asset_sha256 TEXT NOT NULL,
  PRIMARY KEY (trace_id, asset_sha256)
) STRICT;
CREATE INDEX IF NOT EXISTS trace_assets_sha ON trace_assets (asset_sha256, trace_id);
