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
