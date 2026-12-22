-- transfer_notes: what the money was for ("rent"). Part of the log, so never changed or deleted
CREATE TABLE transfer_notes
(
    transfer_id INTEGER PRIMARY KEY REFERENCES transfers(id),
    note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 60)
);
CREATE TRIGGER transfer_notes_no_update BEFORE UPDATE ON transfer_notes BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER transfer_notes_no_delete BEFORE DELETE ON transfer_notes BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- account_names: what the customer calls an account ("Savings"). Only they see it
CREATE TABLE account_names
(
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 30)
);

-- notifications: what the bank tells a customer. Only the facts, the page makes the sentence
CREATE TABLE notifications
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    type TEXT NOT NULL CHECK (type IN ('received', 'money back', 'password changed', 'locked', 'order paid', 'order failed', 'order stopped')),
    account_id INTEGER REFERENCES accounts(id),
    amount BIGINT CHECK (amount IS NULL OR (typeof(amount) = 'integer' AND amount > 0)),
    name TEXT,
    note TEXT,
    seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
CREATE INDEX notifications_user ON notifications (user_id, id);

-- standing_orders: the same transfer every month. day 31 = the last day of a shorter month.
-- failed: how many days in a row it didn't work this month
CREATE TABLE standing_orders
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    request_id TEXT NOT NULL,
    sender_account_id INTEGER NOT NULL REFERENCES accounts(id),
    receiver_account_id INTEGER NOT NULL REFERENCES accounts(id) CHECK (sender_account_id <> receiver_account_id),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    note TEXT,
    day INTEGER NOT NULL CHECK (typeof(day) = 'integer' AND day BETWEEN 1 AND 31),
    next_date TEXT NOT NULL CHECK (next_date IS date(next_date)),
    failed INTEGER NOT NULL DEFAULT 0 CHECK (failed BETWEEN 0 AND 2),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, request_id)
);
CREATE INDEX standing_orders_due ON standing_orders (next_date) WHERE status = 'active';
