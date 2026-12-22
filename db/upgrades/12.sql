-- savings_accounts: accounts that get interest. Money can leave them only to the customer's own accounts.
-- next_month: the first month that wasn't paid yet, "2026-12"
CREATE TABLE savings_accounts
(
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
    next_month TEXT NOT NULL CHECK (next_month IS strftime('%Y-%m', next_month || '-01'))
);

-- interest: the third log, next to entries and transfers. The only money that comes from the bank itself.
-- rate: in hundredths of a percent, 2000 = 20% a year
CREATE TABLE interest
(
    id INTEGER PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    month TEXT NOT NULL,
    rate INTEGER NOT NULL CHECK (typeof(rate) = 'integer' AND rate > 0),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    balance_before BIGINT NOT NULL CHECK (typeof(balance_before) = 'integer' AND balance_before >= 0),
    balance_after BIGINT NOT NULL CHECK (typeof(balance_after) = 'integer' AND balance_after = balance_before + amount),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    UNIQUE (account_id, month)
);
CREATE INDEX interest_account ON interest (account_id, number, amount);
CREATE TRIGGER interest_no_update BEFORE UPDATE ON interest BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER interest_no_delete BEFORE DELETE ON interest BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
