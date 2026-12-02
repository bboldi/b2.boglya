-- Per-person "Hide from Home": presentation only, removed with the membership row.
ALTER TABLE app_member ADD COLUMN hidden_at TEXT;
