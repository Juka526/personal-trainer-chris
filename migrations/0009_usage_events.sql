-- One row per MCP tools/call (#52): which tool, when. No arguments or results, so no health values here.
-- For weekly active users and per-tool usage; deleted with the account.
CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_usage_events_user_created ON usage_events (user_id, created_at);
CREATE INDEX idx_usage_events_created ON usage_events (created_at);
