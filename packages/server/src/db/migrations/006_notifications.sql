ALTER TABLE app_member ADD COLUMN notifications_muted INTEGER NOT NULL DEFAULT 0 CHECK (notifications_muted IN (0,1));
CREATE TABLE push_subscription (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  vapid_key TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX push_person ON push_subscription(person_id);
CREATE TABLE reminder_occurrence (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES record(id) ON DELETE CASCADE,
  field_id TEXT NOT NULL, person_id TEXT NOT NULL,
  due_at TEXT NOT NULL, active INTEGER NOT NULL CHECK (active IN (0,1))
);
CREATE INDEX reminder_due ON reminder_occurrence(active, due_at);
CREATE INDEX reminder_record ON reminder_occurrence(record_id);
CREATE TABLE push_delivery (
  occurrence_id TEXT NOT NULL REFERENCES reminder_occurrence(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES push_subscription(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('pending','sent','cancelled','expired','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL,
  PRIMARY KEY (occurrence_id, subscription_id)
);
