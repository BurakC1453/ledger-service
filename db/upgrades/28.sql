-- ---------- Version 28: "This wasn't me" (the same as db/upgrades/28.sql) ----------

-- payment_reports: a customer says that somebody else made this payment. number: the movement in the log of the whole bank (transfers or entries)
CREATE TABLE payment_reports
(
    id INTEGER PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
CREATE INDEX payment_reports_user ON payment_reports (user_id, created_date);
CREATE TRIGGER payment_reports_no_update BEFORE UPDATE ON payment_reports BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER payment_reports_no_delete BEFORE DELETE ON payment_reports BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- report_answers: come = come to the bank, yours = it was made with your password. One answer, and it stays
CREATE TABLE report_answers
(
    report_id INTEGER PRIMARY KEY NOT NULL REFERENCES payment_reports(id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    answer TEXT NOT NULL CHECK (answer IN ('come', 'yours')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER report_answers_no_update BEFORE UPDATE ON report_answers BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER report_answers_no_delete BEFORE DELETE ON report_answers BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
