-- exchange_rates: what one dollar or euro costs in lira, in 1/10000 lira: 421234 = 42.1234.
-- buy = what the bank pays for it, sell = what the bank wants for it. The newest row counts, old ones stay
CREATE TABLE exchange_rates
(
    id INTEGER PRIMARY KEY,
    currency TEXT NOT NULL CHECK (currency IN ('USD', 'EUR')),
    buy INTEGER NOT NULL CHECK (typeof(buy) = 'integer' AND buy > 0),
    sell INTEGER NOT NULL CHECK (typeof(sell) = 'integer' AND sell > buy),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER exchange_rates_no_update BEFORE UPDATE ON exchange_rates BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER exchange_rates_no_delete BEFORE DELETE ON exchange_rates BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- exchanges: the fourth log. Two accounts of the same customer, two currencies, two amounts
CREATE TABLE exchanges
(
    id INTEGER PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    from_account_id INTEGER NOT NULL REFERENCES accounts(id),
    request_id TEXT NOT NULL,
    to_account_id INTEGER NOT NULL REFERENCES accounts(id) CHECK (from_account_id <> to_account_id),
    rate_id INTEGER NOT NULL REFERENCES exchange_rates(id),
    from_amount BIGINT NOT NULL CHECK (typeof(from_amount) = 'integer' AND from_amount > 0),
    to_amount BIGINT NOT NULL CHECK (typeof(to_amount) = 'integer' AND to_amount > 0),
    from_balance_before BIGINT NOT NULL CHECK (typeof(from_balance_before) = 'integer'),
    from_balance_after BIGINT NOT NULL CHECK (from_balance_after >= 0 AND from_balance_after = from_balance_before - from_amount),
    to_balance_before BIGINT NOT NULL CHECK (typeof(to_balance_before) = 'integer' AND to_balance_before >= 0),
    to_balance_after BIGINT NOT NULL CHECK (to_balance_after = to_balance_before + to_amount),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    UNIQUE (from_account_id, request_id)
);
CREATE INDEX exchanges_from ON exchanges (from_account_id, number, from_amount);
CREATE INDEX exchanges_to ON exchanges (to_account_id, number, to_amount);
CREATE TRIGGER exchanges_no_update BEFORE UPDATE ON exchanges BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER exchanges_no_delete BEFORE DELETE ON exchanges BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- messages: what a customer and the bank wrote to each other. staff_id: who answered, empty = the customer wrote it
CREATE TABLE messages
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    staff_id INTEGER REFERENCES users(id),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 300),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX messages_user ON messages (user_id, id);
CREATE TRIGGER messages_no_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'messages are never changed'); END;
CREATE TRIGGER messages_no_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'messages are never deleted'); END;
