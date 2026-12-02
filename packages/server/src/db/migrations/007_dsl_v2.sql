-- dslVersion 2. The Brief is stored with each App Spec Version (NULL for dslVersion 1).
ALTER TABLE app_spec_version ADD COLUMN brief JSON;
-- Record History names the Action that made a change: its permanent id, its Key at that time, and the run.
ALTER TABLE record_event ADD COLUMN action_id TEXT;
ALTER TABLE record_event ADD COLUMN action_key TEXT;
ALTER TABLE record_event ADD COLUMN run_id TEXT;
CREATE INDEX record_event_run ON record_event (run_id) WHERE run_id IS NOT NULL;
-- Undo receipts of Action runs from web sessions; a run can be undone for 60 seconds.
CREATE TABLE action_run (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES app(id), person_id TEXT NOT NULL,
  action_id TEXT NOT NULL, action_key TEXT NOT NULL, spec_seq INTEGER NOT NULL, last_event INTEGER NOT NULL,
  created_at TEXT NOT NULL, undone_at TEXT
);
