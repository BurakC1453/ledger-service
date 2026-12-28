-- ---------- Version 26: is today really today? (the same as db/upgrades/26.sql) ----------

-- clock_checks: the day looked strange (the bank was closed for long, or the clock went back), and somebody looked and said it's right.
-- staff_id empty = a command on the server
CREATE TABLE clock_checks
(
    day TEXT PRIMARY KEY NOT NULL CHECK (day IS date(day)),
    staff_id INTEGER REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER clock_checks_no_update BEFORE UPDATE ON clock_checks BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER clock_checks_no_delete BEFORE DELETE ON clock_checks BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
