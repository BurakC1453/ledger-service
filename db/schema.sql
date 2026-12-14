-- =====================================================================
-- Ledger Service: database schema (Step 1)
-- Written by: me
--
-- Rebuild the database from this file at any time with:
--     double-click db\reset-db.bat
-- (it deletes db\bank.db and runs this file on a fresh one)
-- =====================================================================

PRAGMA foreign_keys = ON;

-- Tables needed (full list of rules: README, Step 1):
--   users       username (unique, ignoring case), password hash, name (what others see),
--               created date, status,
--               failed logins, locked until (empty = not locked)
--   sessions    who is logged in: fingerprint of the token, user, started at, expires at
--   accounts    belongs to one user, currency, balance, status, created date
--   transfers   sender account, receiver account, receipt number (request_id), amount,
--               both accounts' balance before/after, date
--   atms        the machines: place, fingerprint of the secret key, status
--   entries     deposits / withdrawals: account, ATM, receipt number (request_id),
--               type, amount,
--               balance before/after, date
--
-- Rules to remember:
--   * ids = exactly INTEGER PRIMARY KEY (BIGINT PRIMARY KEY won't auto-number)
--   * money = BIGINT kuruş, never REAL; every money column also checks
--     typeof(...) = 'integer', because SQLite would otherwise accept 'abc' or 10.5
--   * every log row must add up: after = before + or - amount
--   * balance >= 0, amount > 0, sender <> receiver
--   * status only 'active' / 'closed'; currency only 'TRY' / 'USD' / 'EUR'
--   * create "parent" tables before the tables that REFERENCE them
--   * soft delete: users and accounts are never DELETEd, only closed
--   * logs (transfers, deposits/withdrawals) are never deleted or changed;
--     a mistake is fixed with a new, reversing row


-- users
CREATE TABLE users
(
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
    failed_logins INTEGER NOT NULL DEFAULT 0 CHECK (typeof(failed_logins) = 'integer' AND failed_logins >= 0),
    locked_until TEXT
);

-- sessions
CREATE TABLE sessions
(
    token_hash TEXT NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TEXT NOT NULL
);

-- accounts
CREATE TABLE accounts
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),   
    balance BIGINT NOT NULL DEFAULT 0 CHECK (typeof(balance) = 'integer' AND balance >= 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- transfers
CREATE TABLE transfers
(
    id INTEGER PRIMARY KEY,
    sender_account_id INTEGER NOT NULL REFERENCES accounts(id),
    request_id TEXT NOT NULL,
    receiver_account_id INTEGER NOT NULL REFERENCES accounts(id) CHECK (sender_account_id <> receiver_account_id),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    sender_balance_before BIGINT NOT NULL CHECK (typeof(sender_balance_before) = 'integer' AND sender_balance_before >= 0),
    sender_balance_after BIGINT NOT NULL CHECK (typeof(sender_balance_after) = 'integer' AND sender_balance_after >= 0),
    receiver_balance_before BIGINT NOT NULL CHECK (typeof(receiver_balance_before) = 'integer' AND receiver_balance_before >= 0),
    receiver_balance_after BIGINT NOT NULL CHECK (typeof(receiver_balance_after) = 'integer' AND receiver_balance_after >= 0),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (sender_balance_after = sender_balance_before - amount),
    CHECK (receiver_balance_after = receiver_balance_before + amount),
    UNIQUE (sender_account_id, request_id)
);

-- atms
CREATE TABLE atms
(
    id INTEGER PRIMARY KEY,
    place TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- entries
CREATE TABLE entries
(
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    atm_id INTEGER NOT NULL REFERENCES atms(id),
    request_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('deposit', 'withdrawal')),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    balance_before BIGINT NOT NULL CHECK (typeof(balance_before) = 'integer' AND balance_before >= 0),
    balance_after BIGINT NOT NULL CHECK (typeof(balance_after) = 'integer' AND balance_after >= 0),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((type = 'deposit' AND balance_after = balance_before + amount) OR (type = 'withdrawal' AND balance_after = balance_before - amount)),
    UNIQUE (atm_id, request_id)
);

-- indexes: find one account's history without reading every row in the bank
CREATE INDEX entries_account ON entries (account_id);
-- (the sender doesn't need one: UNIQUE (sender_account_id, request_id) already made it)
CREATE INDEX transfers_receiver ON transfers (receiver_account_id);
