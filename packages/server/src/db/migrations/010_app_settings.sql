CREATE TABLE app_setting_values (
  app_id TEXT PRIMARY KEY REFERENCES app(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  data JSON NOT NULL DEFAULT '{}'
);
CREATE TABLE app_setting_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES app(id) ON DELETE CASCADE,
  spec_seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('initialize', 'update', 'reset')),
  actor_id TEXT NOT NULL,
  connection_id TEXT,
  -- Kept with the event so imported history still names the Agent client.
  client_name TEXT,
  at TEXT NOT NULL,
  before JSON NOT NULL,
  after JSON NOT NULL
);
CREATE INDEX app_setting_event_app ON app_setting_event(app_id, seq);
