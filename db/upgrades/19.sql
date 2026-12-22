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
