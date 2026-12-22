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
