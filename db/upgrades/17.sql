-- budgets: how much lira a customer wants to spend on something in a month. Only a plan, it never stops money
CREATE TABLE budgets
(
    user_id INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL,
    amount BIGINT NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
    PRIMARY KEY (user_id, category)
);
