-- ---------- Version 27: ask for it back (the same as db/upgrades/27.sql) ----------

-- payment_returns: "I sent this to the wrong person, please send it back." The request itself is a normal line in money_requests.
-- One for each payment, for ever: a no is a no
CREATE TABLE payment_returns
(
    request_id INTEGER PRIMARY KEY NOT NULL REFERENCES money_requests(id),
    transfer_id INTEGER NOT NULL UNIQUE REFERENCES transfers(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER payment_returns_no_update BEFORE UPDATE ON payment_returns BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER payment_returns_no_delete BEFORE DELETE ON payment_returns BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
