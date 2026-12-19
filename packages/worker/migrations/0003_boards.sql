ALTER TABLE traces ADD COLUMN secrets_scrubbed INTEGER;
ALTER TABLE traces ADD COLUMN values_scrubbed INTEGER;
ALTER TABLE traces ADD COLUMN outputs_withheld INTEGER;
ALTER TABLE traces ADD COLUMN nexus_fresh_input_tokens INTEGER;
ALTER TABLE traces ADD COLUMN nexus_cache_read_tokens INTEGER;

CREATE TABLE boards (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  owner_label TEXT,
  publish_token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX boards_recent ON boards (created_at DESC, slug);

CREATE TABLE board_traces (
  board_slug TEXT NOT NULL REFERENCES boards (slug) ON DELETE CASCADE,
  trace_id TEXT NOT NULL REFERENCES traces (id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (board_slug, trace_id)
) STRICT;
CREATE INDEX board_traces_recent ON board_traces (board_slug, added_at DESC, trace_id);
CREATE INDEX board_traces_trace ON board_traces (trace_id);
