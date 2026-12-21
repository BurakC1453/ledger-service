-- =====================================================================
-- Ledger Service: database schema
-- Written by: me in Step 1, then grown with the cases (#1-#19)
--
-- Rebuild the database from this file at any time with:
--     double-click db\reset-db.bat
-- (it deletes db\bank.db and runs this file on a fresh one)
-- =====================================================================

PRAGMA foreign_keys = ON;

-- Make this number 1 higher when the tables change (also in src/db.mjs),
-- so the server notices an old bank.db
PRAGMA user_version = 8;

-- Tables needed (full list of rules: README, "Golden rules"):
--   users       username (unique, ignoring case), password hash, name (what others see),
--               created date, status, role (customer or staff, never changes; only customers have accounts)
--   wrong_logins  wrong passwords for one user from one address: how many, last wrong try,
--               locked until (empty = not locked). Only that address waits, not the account
--   sessions    who is logged in: fingerprint of the token, user, started at, expires at,
--               wrong approvals (3 = logged out)
--   known_places  addresses where a user has logged in before
--   tries       how often somebody tried something this minute (shared by all servers)
--   accounts    belongs to one user, currency, balance, status, created date
--   transfers   sender account, receiver account, receipt number (request_id), amount,
--               approved (1 = the customer typed the password for it),
--               both accounts' balance before/after, date
--   atms        the machines: place, fingerprint of the secret key, status
--   entries     deposits / withdrawals / money back: account, ATM, receipt number (request_id),
--               type, amount, approved (1 = the customer typed the password at the ATM),
--               cancels (money back only: which withdrawal it gives back),
--               balance before/after, date
--
--   withdrawals  did the cash really come out? waiting / paid / jammed, who said so, when
--   investigations  a customer made 20 deposits in 30 minutes: the staff looks at where the money came from
--   number (transfers and entries): which movement of the whole bank it was, one line for both tables.
--               Two movements can have the same time, but never the same number
--
-- Rules to remember:
--   * ids = exactly INTEGER PRIMARY KEY (BIGINT PRIMARY KEY won't auto-number)
--   * money = BIGINT kuruş, never REAL; every money column also checks
--     typeof(...) = 'integer', because SQLite would otherwise accept 'abc' or 10.5
--   * every log row must add up: after = before + or - amount
--   * balance >= 0, amount > 0, sender <> receiver
--   * status only 'active' / 'closed'; currency only 'TRY' / 'USD' / 'EUR'
--   * a withdrawal is only 'waiting' / 'paid' / 'jammed', and is decided once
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
    role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'staff'))
);

-- wrong_logins: 3 wrong passwords from one address lock only that address for 15 minutes,
-- so a stranger can't lock the customer out of their own account
CREATE TABLE wrong_logins
(
    user_id INTEGER NOT NULL REFERENCES users(id),
    address TEXT NOT NULL,
    failed INTEGER NOT NULL CHECK (typeof(failed) = 'integer' AND failed >= 0),
    last_wrong_try TEXT NOT NULL,
    locked_until TEXT,
    PRIMARY KEY (user_id, address)
);

-- sessions
CREATE TABLE sessions
(
    token_hash TEXT NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TEXT NOT NULL,
    wrong_approvals INTEGER NOT NULL DEFAULT 0
);

-- known_places
CREATE TABLE known_places
(
    user_id INTEGER NOT NULL REFERENCES users(id),
    address TEXT NOT NULL,
    PRIMARY KEY (user_id, address)
);

-- tries
CREATE TABLE tries
(
    who TEXT NOT NULL,
    minute INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (who, minute)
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
    number INTEGER NOT NULL UNIQUE,
    sender_account_id INTEGER NOT NULL REFERENCES accounts(id),
    request_id TEXT NOT NULL,
    receiver_account_id INTEGER NOT NULL REFERENCES accounts(id) CHECK (sender_account_id <> receiver_account_id),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    approved INTEGER NOT NULL CHECK (approved IN (0, 1)),
    sender_balance_before BIGINT NOT NULL CHECK (typeof(sender_balance_before) = 'integer' AND sender_balance_before >= 0),
    sender_balance_after BIGINT NOT NULL CHECK (typeof(sender_balance_after) = 'integer' AND sender_balance_after >= 0),
    receiver_balance_before BIGINT NOT NULL CHECK (typeof(receiver_balance_before) = 'integer' AND receiver_balance_before >= 0),
    receiver_balance_after BIGINT NOT NULL CHECK (typeof(receiver_balance_after) = 'integer' AND receiver_balance_after >= 0),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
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
    number INTEGER NOT NULL UNIQUE,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    atm_id INTEGER NOT NULL REFERENCES atms(id),
    request_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'money back')),
    cancels INTEGER UNIQUE REFERENCES entries(id),
    approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1)),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    balance_before BIGINT NOT NULL CHECK (typeof(balance_before) = 'integer' AND balance_before >= 0),
    balance_after BIGINT NOT NULL CHECK (typeof(balance_after) = 'integer' AND balance_after >= 0),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    CHECK ((type = 'money back') = (cancels IS NOT NULL)),
    CHECK ((type IN ('deposit', 'money back') AND balance_after = balance_before + amount) OR (type = 'withdrawal' AND balance_after = balance_before - amount)),
    UNIQUE (atm_id, request_id)
);

-- withdrawals: the log says the money left the account, this table says if the cash came out.
-- waiting = the money is on hold until the ATM or the bank's staff says what happened
CREATE TABLE withdrawals
(
    entry_id INTEGER PRIMARY KEY REFERENCES entries(id),
    state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'paid', 'jammed')),
    decided_by TEXT CHECK (decided_by IN ('atm', 'staff')),
    decided_date TEXT,
    CHECK ((state = 'waiting') = (decided_by IS NULL)),
    CHECK ((state = 'waiting') = (decided_date IS NULL))
);
CREATE INDEX withdrawals_waiting ON withdrawals (entry_id) WHERE state = 'waiting';

-- investigations: the deposits still work, the customer isn't told. Closed when the staff is done, never deleted
CREATE TABLE investigations
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    deposits INTEGER NOT NULL CHECK (typeof(deposits) = 'integer' AND deposits > 0),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
    closed_date TEXT,
    CHECK ((state = 'open') = (closed_date IS NULL))
);
CREATE INDEX investigations_user ON investigations (user_id, created_date);

-- indexes: find one account's history without reading every row in the bank.
-- The amount is in there too, so adding up an account's log doesn't have to open every row
CREATE INDEX entries_account ON entries (account_id, number, type, amount);
CREATE INDEX transfers_sender ON transfers (sender_account_id, number, amount);
-- for adding up what a customer sent or took out without the password in the last 24 hours
CREATE INDEX accounts_user ON accounts (user_id);
CREATE INDEX entries_not_approved ON entries (account_id, created_date) WHERE type = 'withdrawal' AND approved = 0;
CREATE INDEX transfers_not_approved ON transfers (sender_account_id, created_date) WHERE approved = 0;
CREATE INDEX transfers_receiver ON transfers (receiver_account_id, number, amount);
-- for counting a customer's deposits in the last 30 minutes
CREATE INDEX entries_deposits ON entries (account_id, created_date) WHERE type = 'deposit';

-- Logs can't be changed or deleted, not even by a mistake in our own code
CREATE TRIGGER entries_no_update BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER entries_no_delete BEFORE DELETE ON entries BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
CREATE TRIGGER withdrawals_once BEFORE UPDATE ON withdrawals WHEN OLD.state <> 'waiting'
  BEGIN SELECT RAISE(ABORT, 'this was already decided'); END;
CREATE TRIGGER transfers_no_update BEFORE UPDATE ON transfers BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER transfers_no_delete BEFORE DELETE ON transfers BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
-- Staff can't have accounts, and nobody becomes staff later: staff is only made by npm run staff add
CREATE TRIGGER accounts_only_customers BEFORE INSERT ON accounts
  WHEN (SELECT role FROM users WHERE id = NEW.user_id) IS NOT 'customer'
  BEGIN SELECT RAISE(ABORT, 'only customers have accounts'); END;
CREATE TRIGGER users_role_never_changes BEFORE UPDATE OF role ON users WHEN OLD.role <> NEW.role
  BEGIN SELECT RAISE(ABORT, 'a role never changes'); END;
CREATE TRIGGER investigations_no_delete BEFORE DELETE ON investigations BEGIN SELECT RAISE(ABORT, 'investigations are never deleted'); END;
