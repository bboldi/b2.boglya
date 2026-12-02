CREATE TABLE app (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, timezone TEXT NOT NULL,
  current_seq INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE app_spec_version (
  app_id TEXT NOT NULL REFERENCES app(id), seq INTEGER NOT NULL, spec JSON NOT NULL, summary JSON, actor_id TEXT NOT NULL,
  connection_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY (app_id, seq)
);
CREATE TABLE app_element (
  app_id TEXT NOT NULL REFERENCES app(id), id TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (app_id, id)
);
CREATE TABLE app_member (
  app_id TEXT NOT NULL REFERENCES app(id), person_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','contributor','viewer')),
  PRIMARY KEY (app_id, person_id)
);
CREATE TABLE record (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES app(id), entity_id TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('shared','private')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  data JSON NOT NULL
);
CREATE INDEX record_app_entity ON record (app_id, entity_id, deleted_at);
CREATE TABLE record_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL REFERENCES app(id), record_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create','update','delete','restore','visibility')),
  actor_id TEXT NOT NULL, connection_id TEXT, at TEXT NOT NULL, before JSON, after JSON,
  visibility_then TEXT, creator TEXT
);
CREATE TABLE idempotency (
  connection_id TEXT NOT NULL, tool TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL,
  response JSON NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (connection_id, tool, key)
);
CREATE TABLE agent_connection (
  id TEXT PRIMARY KEY, person_id TEXT NOT NULL, client_id TEXT NOT NULL, client_name TEXT NOT NULL,
  grant TEXT NOT NULL CHECK (grant IN ('read','read+write','build')),
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
);
CREATE UNIQUE INDEX agent_connection_active ON agent_connection (person_id, client_id) WHERE revoked_at IS NULL;
CREATE TABLE one_time_token (
  hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('setup','invite','operator_recovery','account_recovery')),
  person_id TEXT, expires_at TEXT NOT NULL, used_at TEXT, created_by TEXT
);
CREATE TABLE setting (key TEXT PRIMARY KEY, value JSON NOT NULL);
CREATE INDEX record_event_record ON record_event (record_id, seq);
