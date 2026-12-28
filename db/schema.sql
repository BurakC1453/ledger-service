-- =====================================================================
-- Ledger Service: database schema
-- Written by: me in Step 1, then grown with the cases (#1-#48)
--
-- Rebuild the database from this file at any time with:
--     double-click db\reset-db.bat
-- (it deletes db\bank.db and runs this file on a fresh one)
-- =====================================================================

PRAGMA foreign_keys = ON;

-- Make this number 1 higher when the tables change (also in src/db.mjs, tools/check-setup.mjs and
-- tools/upgrade-db.mjs), and put the change into db/upgrades/<number>.sql too, so an old bank can be upgraded
PRAGMA user_version = 28;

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
--   investigations  a customer made 20 deposits in 30 minutes, or 50 000 in 24 hours: the staff looks at where the money came from
--   transfer_notes, account_names, notifications, standing_orders: see the end of this file (version 9)
--   frozen_accounts, savings_goals, money_requests: the same (version 10)
--   daily_limits, transfer_categories, password_resets: the same (version 11)
--   savings_accounts, interest: the same (version 12)
--   exchange_rates, exchanges, messages: the same (version 13)
--   loans, loan_moves, one_time_orders: the same (version 14)
--   staff_log: the same (version 15)
--   bosses: the same (version 16)
--   budgets: the same (version 17)
--   term_deposits, companies: the same (version 18)
--   bill_orders, guesses: the same (version 19)
--   long_investigations, atm_counts: the same (version 20)
--   investigation_sums: the same (version 21)
--   exchange_stops: the same (version 22)
--   nights, night_books, staff_checks: the same (version 23)
--   night_logs, alarms, alarm_answers, staff_doubts: the same (version 24)
--   safe_moves: the same (version 25)
--   clock_checks: the same (version 26)
--   payment_returns: the same (version 27)
--   payment_reports, report_answers: the same (version 28)
--   number (transfers, entries, interest, exchanges and loan_moves): which movement of the whole bank it was, one line for all five.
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

-- ---------- Version 9: notes, names, notifications, standing orders (the same as db/upgrades/9.sql) ----------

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

-- loans: the bank lends money, the staff decides, and it comes back every month.
-- rate: per month, in hundredths of a percent: 300 = 3%. remaining: what is still owed, without interest.
-- late: an instalment is due, but the money wasn't there. day: of the month, 31 = always the last day
CREATE TABLE loans
(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    months INTEGER NOT NULL CHECK (typeof(months) = 'integer' AND months > 0),
    rate INTEGER NOT NULL CHECK (typeof(rate) = 'integer' AND rate > 0),
    instalment BIGINT NOT NULL CHECK (typeof(instalment) = 'integer' AND instalment > 0),
    state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'active', 'paid', 'refused', 'cancelled')),
    remaining BIGINT NOT NULL CHECK (typeof(remaining) = 'integer' AND remaining BETWEEN 0 AND amount),
    paid INTEGER NOT NULL DEFAULT 0,
    day INTEGER CHECK (day BETWEEN 1 AND 31),
    next_date TEXT,
    late INTEGER NOT NULL DEFAULT 0 CHECK (late IN (0, 1)),
    staff_id INTEGER REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    decided_date TEXT,
    CHECK (state <> 'active' OR (next_date IS NOT NULL AND day IS NOT NULL AND staff_id IS NOT NULL AND remaining > 0)),
    CHECK (state <> 'paid' OR remaining = 0)
);
-- One at a time for each customer, also when two phones ask at the same moment
CREATE UNIQUE INDEX one_open_loan ON loans (user_id) WHERE state IN ('waiting', 'active');

-- loan_moves: the fifth log. step 0 = the loan comes in, 1, 2, 3... = money goes back. interest: the part that isn't debt
CREATE TABLE loan_moves
(
    id INTEGER PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    loan_id INTEGER NOT NULL REFERENCES loans(id),
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    step INTEGER NOT NULL CHECK (typeof(step) = 'integer' AND step >= 0),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    interest BIGINT NOT NULL CHECK (typeof(interest) = 'integer' AND interest BETWEEN 0 AND amount),
    balance_before BIGINT NOT NULL CHECK (typeof(balance_before) = 'integer' AND balance_before >= 0),
    balance_after BIGINT NOT NULL CHECK (typeof(balance_after) = 'integer' AND balance_after >= 0),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    UNIQUE (loan_id, step),
    CHECK (balance_after = balance_before + CASE step WHEN 0 THEN amount ELSE -amount END),
    CHECK (step > 0 OR interest = 0)
);
CREATE INDEX loan_moves_account ON loan_moves (account_id, number, step, amount);
CREATE TRIGGER loan_moves_no_update BEFORE UPDATE ON loan_moves BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER loan_moves_no_delete BEFORE DELETE ON loan_moves BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- one_time_orders: these standing orders pay only once, on the day the customer chose, and then they are closed
CREATE TABLE one_time_orders
(
    order_id INTEGER PRIMARY KEY REFERENCES standing_orders(id)
);

-- staff_log: everything the staff did, and which customer's account they looked at.
-- staff_id: who, empty = a command on the server (npm run ...). user_id: which customer it was about, if any
CREATE TABLE staff_log
(
    id INTEGER PRIMARY KEY,
    staff_id INTEGER REFERENCES users(id),
    what TEXT NOT NULL CHECK (length(what) BETWEEN 1 AND 30),
    user_id INTEGER REFERENCES users(id),
    detail TEXT NOT NULL CHECK (length(detail) BETWEEN 1 AND 200),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX staff_log_look ON staff_log (user_id, what, id);
CREATE TRIGGER staff_log_no_update BEFORE UPDATE ON staff_log BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER staff_log_no_delete BEFORE DELETE ON staff_log BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- bosses: staff members who may decide more. until: empty = still a boss. Rows are never deleted:
-- a bank that once had a boss doesn't go back to "everybody may do everything" when the boss leaves
CREATE TABLE bosses
(
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    since TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    until TEXT
);
CREATE TRIGGER bosses_no_delete BEFORE DELETE ON bosses BEGIN SELECT RAISE(ABORT, 'bosses are never deleted'); END;

-- budgets: how much lira a customer wants to spend on something in a month. Only a plan, it never stops money
CREATE TABLE budgets
(
    user_id INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL,
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    PRIMARY KEY (user_id, category)
);

-- term_deposits: money that is locked for some months and earns more interest. Each one is its own account:
-- the money goes in once (a transfer) and back once (interest + a transfer), then the account is closed.
-- rate: in hundredths of a percent a year. broken = ended early, without interest
CREATE TABLE term_deposits
(
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
    from_account_id INTEGER NOT NULL REFERENCES accounts(id),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    months INTEGER NOT NULL CHECK (typeof(months) = 'integer' AND months > 0),
    rate INTEGER NOT NULL CHECK (typeof(rate) = 'integer' AND rate > 0),
    start_day TEXT NOT NULL CHECK (start_day IS date(start_day)),
    end_day TEXT NOT NULL CHECK (end_day IS date(end_day) AND end_day > start_day),
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paid', 'broken')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (account_id <> from_account_id)
);
CREATE INDEX term_deposits_from ON term_deposits (from_account_id);
CREATE TRIGGER term_deposits_no_delete BEFORE DELETE ON term_deposits BEGIN SELECT RAISE(ABORT, 'time deposits are never deleted'); END;

-- companies: accounts that bills can be paid to, checked by the bank. digits = how long their customer numbers are
CREATE TABLE companies
(
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
    digits INTEGER NOT NULL CHECK (typeof(digits) = 'integer' AND digits BETWEEN 4 AND 12),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- bill_orders: these standing orders pay a bill every month. The company is checked again on every payment day
CREATE TABLE bill_orders
(
    order_id INTEGER PRIMARY KEY REFERENCES standing_orders(id)
);

-- guesses: wrong passwords for one user from places where they never logged in before, all places together.
-- since: when the first one came. 24 hours later the counting starts again
CREATE TABLE guesses
(
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    count INTEGER NOT NULL CHECK (typeof(count) = 'integer' AND count >= 0),
    since TEXT NOT NULL
);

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

-- ---------- Version 22: stop a wrong exchange rate (the same as db/upgrades/22.sql) ----------

-- exchange_stops: somebody stopped exchanging this currency, because this rate is wrong. It opens again with the next rate:
-- a stop belongs to one rate, so nothing has to be changed or deleted. staff_id empty = a command on the server
CREATE TABLE exchange_stops
(
    rate_id INTEGER PRIMARY KEY REFERENCES exchange_rates(id),
    staff_id INTEGER REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER exchange_stops_no_update BEFORE UPDATE ON exchange_stops BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER exchange_stops_no_delete BEFORE DELETE ON exchange_stops BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- ---------- Version 23: the night, and four eyes (the same as db/upgrades/23.sql) ----------

-- nights: once a day the bank closes the day before: it checks everything, writes down its own books and puts a seal on the logs.
-- up_to: the last movement before it. seal: a fingerprint of everything since the last night, and of the seal before.
-- first_wrong: the first mistake the check found, empty = none. id: the order they were closed in. The day can't say that,
-- the clock of the computer may have been wrong once
CREATE TABLE nights
(
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL UNIQUE CHECK (day IS date(day)),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    checked INTEGER NOT NULL CHECK (typeof(checked) = 'integer' AND checked >= 0),
    wrong INTEGER NOT NULL CHECK (typeof(wrong) = 'integer' AND wrong >= 0),
    first_wrong TEXT CHECK (length(first_wrong) BETWEEN 1 AND 200),
    seal TEXT NOT NULL CHECK (length(seal) = 64),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((wrong = 0) = (first_wrong IS NULL))
);
CREATE TRIGGER nights_no_update BEFORE UPDATE ON nights BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER nights_no_delete BEFORE DELETE ON nights BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- night_books: what the bank had, what it owed and what was its own that night, one line per currency
CREATE TABLE night_books
(
    day TEXT NOT NULL REFERENCES nights(day),
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    has BIGINT NOT NULL CHECK (typeof(has) = 'integer'),
    owes BIGINT NOT NULL CHECK (typeof(owes) = 'integer'),
    own BIGINT NOT NULL CHECK (typeof(own) = 'integer' AND own = has - owes),
    PRIMARY KEY (day, currency)
);
CREATE TRIGGER night_books_no_update BEFORE UPDATE ON night_books BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER night_books_no_delete BEFORE DELETE ON night_books BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- staff_checks: four eyes. A second staff member looked at something in the staff log and said if it's right.
-- staff_id empty = it happened before the bank had this
CREATE TABLE staff_checks
(
    log_id INTEGER PRIMARY KEY REFERENCES staff_log(id),
    staff_id INTEGER REFERENCES users(id),
    fine INTEGER NOT NULL CHECK (fine IN (0, 1)),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER staff_checks_no_update BEFORE UPDATE ON staff_checks BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER staff_checks_no_delete BEFORE DELETE ON staff_checks BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
INSERT INTO staff_checks (log_id, fine) SELECT id, 1 FROM staff_log WHERE what <> 'bank restored';

-- night_logs: seals for the logs that are not movements of money. up_to: the last id of that log that is in the seal.
-- Its own table: a new column in an old table would break every old seal
CREATE TABLE night_logs
(
    day TEXT NOT NULL REFERENCES nights(day),
    log TEXT NOT NULL CHECK (log IN ('staff_log', 'atm_counts', 'exchange_rates')),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    seal TEXT NOT NULL CHECK (length(seal) = 64),
    PRIMARY KEY (day, log)
);
CREATE TRIGGER night_logs_no_update BEFORE UPDATE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER night_logs_no_delete BEFORE DELETE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- alarms: everything a night found wrong. It stays until a staff member answers it
CREATE TABLE alarms
(
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL REFERENCES nights(day),
    text TEXT NOT NULL UNIQUE CHECK (length(text) BETWEEN 1 AND 200),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER alarms_no_update BEFORE UPDATE ON alarms BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER alarms_no_delete BEFORE DELETE ON alarms BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- alarm_answers: one answer for each alarm, and it stays
CREATE TABLE alarm_answers
(
    alarm_id INTEGER PRIMARY KEY REFERENCES alarms(id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    text TEXT NOT NULL CHECK (typeof(text) = 'text' AND length(text) BETWEEN 3 AND 150),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER alarm_answers_no_update BEFORE UPDATE ON alarm_answers BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER alarm_answers_no_delete BEFORE DELETE ON alarm_answers BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- staff_doubts: somebody said "right", and later somebody says it is not
CREATE TABLE staff_doubts
(
    log_id INTEGER PRIMARY KEY REFERENCES staff_checks(log_id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER staff_doubts_no_update BEFORE UPDATE ON staff_doubts BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER staff_doubts_no_delete BEFORE DELETE ON staff_doubts BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
INSERT OR IGNORE INTO alarms (day, text) SELECT day, first_wrong FROM nights WHERE wrong > 0 ORDER BY id;

-- ---------- Version 25: the safe (the same as db/upgrades/25.sql) ----------

-- safe_moves: the bank's cash that is not in a machine. What is in the safe = all amounts of a currency together, never below 0.
-- own money = the owner of the bank brought cash or took some home, from ATM = a bag from a machine was counted into the safe,
-- to ATM = it was put into a machine at a count. expected = what should have been in the bag. amount = what really moved, below 0 = out.
-- A count that took cash out and has no line here is a bag that nobody counted yet. staff_id empty = a command on the server
CREATE TABLE safe_moves
(
    id INTEGER PRIMARY KEY,
    currency TEXT NOT NULL CHECK (currency IN ('TRY', 'USD', 'EUR')),
    kind TEXT NOT NULL CHECK (kind IN ('own money', 'from ATM', 'to ATM')),
    count_id INTEGER UNIQUE REFERENCES atm_counts(id),
    expected BIGINT CHECK (expected IS NULL OR (typeof(expected) = 'integer' AND expected > 0)),
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer'),
    staff_id INTEGER REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
    CHECK ((kind = 'own money') = (count_id IS NULL)),
    CHECK ((kind = 'from ATM') = (expected IS NOT NULL)),
    CHECK ((kind = 'own money' AND amount <> 0) OR (kind = 'from ATM' AND amount >= 0) OR (kind = 'to ATM' AND amount < 0))
);
-- what is in the safe and what happened to a count is asked all the time
CREATE INDEX safe_moves_currency ON safe_moves (currency, amount);
-- The old counts: nobody knows any more where that cash went, so it all came into the safe or out of it.
-- If more went out than came in, the bank must have had own money there before
INSERT INTO safe_moves (currency, kind, amount, created_date)
SELECT currency, 'own money', -MIN(inside), MIN(created_date)
FROM (SELECT currency, created_date, SUM(counted - left_inside) OVER (PARTITION BY currency ORDER BY id) AS inside FROM atm_counts)
GROUP BY currency HAVING MIN(inside) < 0;
INSERT INTO safe_moves (currency, kind, count_id, expected, amount, staff_id, created_date)
SELECT currency, CASE WHEN counted > left_inside THEN 'from ATM' ELSE 'to ATM' END, id, CASE WHEN counted > left_inside THEN counted - left_inside END, counted - left_inside, staff_id, created_date
FROM atm_counts WHERE counted <> left_inside ORDER BY id;
CREATE TRIGGER safe_moves_no_update BEFORE UPDATE ON safe_moves BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER safe_moves_no_delete BEFORE DELETE ON safe_moves BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- night_logs again: the safe gets a seal too. SQLite can't change a CHECK, so the table is built new and every line is copied
CREATE TABLE night_logs_new
(
    day TEXT NOT NULL REFERENCES nights(day),
    log TEXT NOT NULL CHECK (log IN ('staff_log', 'atm_counts', 'exchange_rates', 'safe_moves')),
    up_to INTEGER NOT NULL CHECK (typeof(up_to) = 'integer' AND up_to >= 0),
    seal TEXT NOT NULL CHECK (length(seal) = 64),
    PRIMARY KEY (day, log)
);
INSERT INTO night_logs_new SELECT * FROM night_logs;
DROP TABLE night_logs;
ALTER TABLE night_logs_new RENAME TO night_logs;
CREATE TRIGGER night_logs_no_update BEFORE UPDATE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER night_logs_no_delete BEFORE DELETE ON night_logs BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- ---------- Version 26: is today really today? (the same as db/upgrades/26.sql) ----------

-- clock_checks: the day looked strange (the bank was closed for long, or the clock went back), and somebody looked and said it's right.
-- staff_id empty = a command on the server
CREATE TABLE clock_checks
(
    day TEXT PRIMARY KEY NOT NULL CHECK (day IS date(day)),
    staff_id INTEGER REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER clock_checks_no_update BEFORE UPDATE ON clock_checks BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER clock_checks_no_delete BEFORE DELETE ON clock_checks BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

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

-- ---------- Version 28: "This wasn't me" (the same as db/upgrades/28.sql) ----------

-- payment_reports: a customer says that somebody else made this payment. number: the movement in the log of the whole bank (transfers or entries)
CREATE TABLE payment_reports
(
    id INTEGER PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);
CREATE INDEX payment_reports_user ON payment_reports (user_id, created_date);
CREATE TRIGGER payment_reports_no_update BEFORE UPDATE ON payment_reports BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER payment_reports_no_delete BEFORE DELETE ON payment_reports BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;

-- report_answers: come = come to the bank, yours = it was made with your password. One answer, and it stays
CREATE TABLE report_answers
(
    report_id INTEGER PRIMARY KEY NOT NULL REFERENCES payment_reports(id),
    staff_id INTEGER NOT NULL REFERENCES users(id),
    answer TEXT NOT NULL CHECK (answer IN ('come', 'yours')),
    created_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER report_answers_no_update BEFORE UPDATE ON report_answers BEGIN SELECT RAISE(ABORT, 'logs are never changed'); END;
CREATE TRIGGER report_answers_no_delete BEFORE DELETE ON report_answers BEGIN SELECT RAISE(ABORT, 'logs are never deleted'); END;
