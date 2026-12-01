-- Inactivity retention (#3): accounts unused for 12 months are deleted by the daily cron.
ALTER TABLE users ADD COLUMN last_active_at TEXT;
UPDATE users SET last_active_at = created_at;
CREATE INDEX idx_users_last_active ON users (last_active_at);
