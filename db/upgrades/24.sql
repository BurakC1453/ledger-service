-- night_logs: seals for the logs that are not movements of money. up_to: the last id of that log that is in the seal.
-- Its own table: a new column in an old table would break every old seal
CREATE TABLE night_logs
(
    day TEXT NOT NULL REFERENCES nights(day),
    log TEXT NOT NULL CHECK (log IN ('staff_log', 'atm_counts', 'exchange_rates')),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    seal TEXT NOT NULL CHECK (length(seal) = 64),
    PRIMARY KEY (day, log)
);
CREATE TRIGGER night_logs_no_update BEFORE UPDATE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER night_logs_no_delete BEFORE DELETE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- alarms: everything a night found wrong. It stays until a staff member answers it
CREATE TABLE alarms
(
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL REFERENCES nights(day),
    text TEXT NOT NULL UNIQUE CHECK (length(text) BETWEEN 1 AND 200),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER alarms_no_update BEFORE UPDATE ON alarms BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER alarms_no_delete BEFORE DELETE ON alarms BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- alarm_answers: one answer for each alarm, and it stays
CREATE TABLE alarm_answers
(
    alarm_id INTEGER PRIMARY KEY REFERENCES alarms(id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    text TEXT NOT NULL CHECK (typeof(text) = 'text' AND length(text) BETWEEN 3 AND 150),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER alarm_answers_no_update BEFORE UPDATE ON alarm_answers BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER alarm_answers_no_delete BEFORE DELETE ON alarm_answers BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- staff_doubts: somebody said "right", and later somebody says it is not
CREATE TABLE staff_doubts
(
    log_id INTEGER PRIMARY KEY REFERENCES staff_checks(log_id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER staff_doubts_no_update BEFORE UPDATE ON staff_doubts BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER staff_doubts_no_delete BEFORE DELETE ON staff_doubts BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
INSERT OR IGNORE INTO alarms (day, text) SELECT day, first_wrong FROM nights WHERE wrong > 0 ORDER BY id;
