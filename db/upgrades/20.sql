-- ---------- Version 20: limits for invented deposits, counting the cash (the same as db/upgrades/20.sql) ----------

-- long_investigations: these investigations are about 50 000 in 24 hours. The others are about 20 deposits in 30 minutes
CREATE TABLE long_investigations
(
    investigation_id INTEGER PRIMARY KEY REFERENCES investigations(id)
);

-- for adding up what one ATM took in during the last 24 hours
CREATE INDEX entries_atm_deposits ON entries (atm_id, created_date, account_id, amount) WHERE type = 'deposit';

-- atm_counts: somebody counted the real cash in a machine. expected = what the bank thought was inside (may be below 0),
-- left_inside = what stayed in the machine, up_to = the last entry this count includes. staff_id empty = a command on the server
CREATE TABLE atm_counts
(
    id INTEGER PRIMARY KEY,
    atm_id INTEGER NOT NULL REFERENCES atms(id),
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    staff_id INTEGER REFERENCES users(id),
    expected BIGINT NOT NULL CHECK (typeof(expected) = 'integer'),
    counted BIGINT NOT NULL CHECK (typeof(counted) = 'integer' AND counted >= 0),
    left_inside BIGINT NOT NULL CHECK (typeof(left_inside) = 'integer' AND left_inside >= 0),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
CREATE INDEX atm_counts_atm ON atm_counts (atm_id, currency, id);
CREATE TRIGGER atm_counts_no_update BEFORE UPDATE ON atm_counts BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER atm_counts_no_delete BEFORE DELETE ON atm_counts BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
