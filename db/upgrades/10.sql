-- frozen_accounts: no money can leave these until the owner unfreezes them with the password
CREATE TABLE frozen_accounts
(
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- savings_goals: how much the customer wants to have on an account one day
CREATE TABLE savings_goals
(
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0)
);

-- money_requests: "please send me 150". user_id asks, the money goes to receiver_account_id.
-- payer_account_id is only what was typed: it may not exist, and the one who asks is never told.
-- reaches: 1 = there is somebody who can see it
CREATE TABLE money_requests
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    request_id TEXT NOT NULL,
    receiver_account_id INTEGER NOT NULL REFERENCES accounts(id),
    payer_account_id INTEGER NOT NULL CHECK (payer_account_id <> receiver_account_id),
    reaches INTEGER NOT NULL CHECK (reaches IN (0, 1)),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    note TEXT,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'paid', 'refused', 'cancelled')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, request_id)
);
CREATE INDEX money_requests_payer ON money_requests (payer_account_id) WHERE status = 'waiting';

-- notifications again, with everything in it: the old table had a fixed list of types, so nothing new could be told
CREATE TABLE new_notifications
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    type TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 30),
    account_id INTEGER REFERENCES accounts(id),
    amount BIGINT CHECK (amount IS NULL OR (typeof(amount) = 'integer' AND amount > 0)),
    name TEXT,
    note TEXT,
    seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
INSERT INTO new_notifications SELECT id, user_id, type, account_id, amount, name, note, seen, created_date FROM notifications;
DROP TABLE notifications;
ALTER TABLE new_notifications RENAME TO notifications;
CREATE INDEX notifications_user ON notifications (user_id, id);
