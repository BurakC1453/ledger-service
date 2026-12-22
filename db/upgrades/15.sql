-- staff_log: everything the staff did, and which customer's account they looked at.
-- staff_id: who, empty = a command on the server (npm run ...). user_id: which customer it was about, if any
CREATE TABLE staff_log
(
    id INTEGER PRIMARY KEY,
    staff_id INTEGER REFERENCES users(id),
    what TEXT NOT NULL CHECK (length(what) BETWEEN 1 AND 30),
    user_id INTEGER REFERENCES users(id),
    detail TEXT NOT NULL CHECK (length(detail) BETWEEN 1 AND 200),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX staff_log_look ON staff_log (user_id, what, id);
CREATE TRIGGER staff_log_no_update BEFORE UPDATE ON staff_log BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER staff_log_no_delete BEFORE DELETE ON staff_log BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
