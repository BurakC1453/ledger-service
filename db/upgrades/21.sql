-- ---------- Version 21: money after an investigation, withdrawals stay (the same as db/upgrades/21.sql) ----------

-- investigation_sums: which currency a slow investigation added up, and the last entry it includes.
-- The next one of this customer and currency only counts what came after it
CREATE TABLE investigation_sums
(
    investigation_id INTEGER PRIMARY KEY REFERENCES investigations(id),
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0)
);

-- what happened to the cash is part of the log too
CREATE TRIGGER withdrawals_no_delete BEFORE DELETE ON withdrawals BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
