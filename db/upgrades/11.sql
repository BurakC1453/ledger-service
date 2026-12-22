-- daily_limits: at most so much may leave in 24 hours, chosen by the customer. No row = no limit
CREATE TABLE daily_limits
(
    user_id INTEGER NOT NULL REFERENCES users(id),
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    PRIMARY KEY (user_id, currency)
);

-- transfer_categories: what kind of spending it was. Only the sender sees it and can change it, so it's not part of the log
CREATE TABLE transfer_categories
(
    transfer_id INTEGER PRIMARY KEY REFERENCES transfers(id),
    category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 20)
);

-- password_resets: the staff gave a customer a new password. Who did it stays here forever.
-- changed: 1 = the customer has chosen their own password since then
CREATE TABLE password_resets
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    changed INTEGER NOT NULL DEFAULT 0 CHECK (changed IN (0, 1)),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX password_resets_user ON password_resets (user_id, created_date);
CREATE TRIGGER password_resets_no_delete BEFORE DELETE ON password_resets BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
