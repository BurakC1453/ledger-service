-- bosses: staff members who may decide more. until: empty = still a boss. Rows are never deleted:
-- a bank that once had a boss doesn't go back to "everybody may do everything" when the boss leaves
CREATE TABLE bosses
(
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    since TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    until TEXT
);
CREATE TRIGGER bosses_no_delete BEFORE DELETE ON bosses BEGIN SELECT RAISE(ABORT, 'bosses are never deleted'); END;
