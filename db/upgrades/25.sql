-- ---------- Version 25: the safe (the same as db/upgrades/25.sql) ----------

-- safe_moves: the bank's cash that is not in a machine. What is in the safe = all amounts of a currency together, never below 0.
-- own money = the owner of the bank brought cash or took some home, from ATM = a bag from a machine was counted into the safe,
-- to ATM = it was put into a machine at a count. expected = what should have been in the bag. amount = what really moved, below 0 = out.
-- A count that took cash out and has no line here is a bag that nobody counted yet. staff_id empty = a command on the server
CREATE TABLE safe_moves
(
    id INTEGER PRIMARY KEY,
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    kind TEXT NOT NULL CHECK (kind IN ('own money', 'from ATM', 'to ATM')),
    count_id INTEGER UNIQUE REFERENCES atm_counts(id),
    expected BIGINT CHECK (expected IS NULL OR (typeof(expected) = 'integer' AND expected > 0)),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer'),
    staff_id INTEGER REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    CHECK ((kind = 'own money') = (count_id IS NULL)),
    CHECK ((kind = 'from ATM') = (expected IS NOT NULL)),
    CHECK ((kind = 'own money' AND amount <> 0) OR (kind = 'from ATM' AND amount >= 0) OR (kind = 'to ATM' AND amount < 0))
);
-- what is in the safe and what happened to a count is asked all the time
CREATE INDEX safe_moves_currency ON safe_moves (currency, amount);
-- The old counts: nobody knows any more where that cash went, so it all came into the safe or out of it.
-- If more went out than came in, the bank must have had own money there before
INSERT INTO safe_moves (currency, kind, amount, created_date)
SELECT currency, 'own money', -MIN(inside), MIN(created_date)
FROM (SELECT currency, created_date, SUM(counted - left_inside) OVER (PARTITION BY currency ORDER BY id) AS inside FROM atm_counts)
GROUP BY currency HAVING MIN(inside) < 0;
INSERT INTO safe_moves (currency, kind, count_id, expected, amount, staff_id, created_date)
SELECT currency, CASE WHEN counted > left_inside THEN 'from ATM' ELSE 'to ATM' END, id, CASE WHEN counted > left_inside THEN counted - left_inside END, counted - left_inside, staff_id, created_date
FROM atm_counts WHERE counted <> left_inside ORDER BY id;
CREATE TRIGGER safe_moves_no_update BEFORE UPDATE ON safe_moves BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER safe_moves_no_delete BEFORE DELETE ON safe_moves BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- night_logs again: the safe gets a seal too. SQLite can't change a CHECK, so the table is built new and every line is copied
CREATE TABLE night_logs_new
(
    day TEXT NOT NULL REFERENCES nights(day),
    log TEXT NOT NULL CHECK (log IN ('staff_log', 'atm_counts', 'exchange_rates', 'safe_moves')),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    seal TEXT NOT NULL CHECK (length(seal) = 64),
    PRIMARY KEY (day, log)
);
INSERT INTO night_logs_new SELECT * FROM night_logs;
DROP TABLE night_logs;
ALTER TABLE night_logs_new RENAME TO night_logs;
CREATE TRIGGER night_logs_no_update BEFORE UPDATE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER night_logs_no_delete BEFORE DELETE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
