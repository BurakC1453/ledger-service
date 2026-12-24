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
