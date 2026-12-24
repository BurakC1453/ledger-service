-- nights: once a day the bank closes the day before: it checks everything, writes down its own books and puts a seal on the logs.
-- up_to: the last movement before it. seal: a fingerprint of everything since the last night, and of the seal before.
-- first_wrong: the first mistake the check found, empty = none. id: the order they were closed in. The day can't say that,
-- the clock of the computer may have been wrong once
CREATE TABLE nights
(
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL UNIQUE CHECK (day IS date(day)),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    checked INTEGER NOT NULL CHECK (typeof(checked) = 'integer' AND checked >= 0),
    wrong INTEGER NOT NULL CHECK (typeof(wrong) = 'integer' AND wrong >= 0),
    first_wrong TEXT CHECK (length(first_wrong) BETWEEN 1 AND 200),
    seal TEXT NOT NULL CHECK (length(seal) = 64),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((wrong = 0) = (first_wrong IS NULL))
);
CREATE TRIGGER nights_no_update BEFORE UPDATE ON nights BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER nights_no_delete BEFORE DELETE ON nights BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- night_books: what the bank had, what it owed and what was its own that night, one line per currency
CREATE TABLE night_books
(
    day TEXT NOT NULL REFERENCES nights(day),
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    has BIGINT NOT NULL CHECK (typeof(has) = 'integer'),
    owes BIGINT NOT NULL CHECK (typeof(owes) = 'integer'),
    own BIGINT NOT NULL CHECK (typeof(own) = 'integer' AND own = has - owes),
    PRIMARY KEY (day, currency)
);
CREATE TRIGGER night_books_no_update BEFORE UPDATE ON night_books BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER night_books_no_delete BEFORE DELETE ON night_books BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- staff_checks: four eyes. A second staff member looked at something in the staff log and said if it's right.
-- staff_id empty = it happened before the bank had this
CREATE TABLE staff_checks
(
    log_id INTEGER PRIMARY KEY REFERENCES staff_log(id),
    staff_id INTEGER REFERENCES users(id),
    fine INTEGER NOT NULL CHECK (fine IN (0, 1)),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER staff_checks_no_update BEFORE UPDATE ON staff_checks BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER staff_checks_no_delete BEFORE DELETE ON staff_checks BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
INSERT INTO staff_checks (log_id, fine) SELECT id, 1 FROM staff_log WHERE what <> 'bank restored';
