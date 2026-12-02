ALTER TABLE app_spec_version ADD COLUMN client_name TEXT;
ALTER TABLE record_event ADD COLUMN visibility_after TEXT;
ALTER TABLE record_event ADD COLUMN spec_seq INTEGER;
ALTER TABLE record_event ADD COLUMN client_name TEXT;
CREATE INDEX record_event_app ON record_event(app_id, seq);

-- Sequence boundaries avoid clock ties when membership and Records change in one millisecond.
CREATE TABLE history_access (
  app_id TEXT NOT NULL REFERENCES app(id) ON DELETE CASCADE, person_id TEXT NOT NULL,
  role TEXT NOT NULL, since_seq INTEGER NOT NULL, until_seq INTEGER
);
CREATE INDEX history_access_person ON history_access(app_id, person_id);
INSERT INTO history_access(app_id, person_id, role, since_seq)
  SELECT app_id, person_id, role, (SELECT coalesce(max(seq), 0) FROM record_event) FROM app_member;
CREATE TRIGGER history_member_add AFTER INSERT ON app_member BEGIN
  INSERT INTO history_access(app_id, person_id, role, since_seq)
    VALUES (NEW.app_id, NEW.person_id, NEW.role, (SELECT coalesce(max(seq), 0) FROM record_event));
END;
CREATE TRIGGER history_member_role AFTER UPDATE OF role ON app_member WHEN OLD.role <> NEW.role BEGIN
  UPDATE history_access SET until_seq = (SELECT coalesce(max(seq), 0) FROM record_event)
    WHERE app_id = OLD.app_id AND person_id = OLD.person_id AND until_seq IS NULL;
  INSERT INTO history_access(app_id, person_id, role, since_seq)
    VALUES (NEW.app_id, NEW.person_id, NEW.role, (SELECT coalesce(max(seq), 0) FROM record_event));
END;
CREATE TRIGGER history_member_remove AFTER DELETE ON app_member BEGIN
  UPDATE history_access SET until_seq = (SELECT coalesce(max(seq), 0) FROM record_event)
    WHERE app_id = OLD.app_id AND person_id = OLD.person_id AND until_seq IS NULL;
END;

CREATE TABLE historical_identity (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES app(id) ON DELETE CASCADE, name TEXT NOT NULL
);
