# SQLite Cheat Sheet

2026-12-05 · felix

Most queries start with spotting which tool the question is asking for.

## Quick lookup

| If the question says | Reach for |
| --- | --- |
| "with their", "including those without" | Join |
| "for each", "per", "how many" | Group by |
| "top N per group", "running total", "previous" | Window function |
| "this query is slow" | Index |
| "first work out X, then", "hierarchy" | CTE |
| "has at least one", "in both lists" | Subquery or set operation |
| "all or nothing", "log every change" | Transaction or trigger |

| Tool | What happens to your rows |
| --- | --- |
| Join | Can grow, shrink or stay the same |
| Group by | One row per group |
| Window function | Same rows, extra column |
| Index | Same result, found differently |
| CTE | Depends on the query inside |

## Roadmap

Work through the stages in order, and tick a box once you can write the query without looking.

**Stage 1: Basics**

- [ ] Create tables with types and constraints
- [ ] Insert, select, update, delete
- [ ] Filter, sort, group

**Stage 2: Combining data**

- [ ] All join types
- [ ] Subqueries and set operations
- [ ] CTEs, including recursive ones

**Stage 3: Interview level**

- [ ] Window functions
- [ ] Indexes and query plans
- [ ] Transactions

**Stage 4: Project ready**

- [ ] Views, triggers, upsert
- [ ] Dates, JSON, full-text search
- [ ] SQLite gotchas
- [ ] All practice questions solved

## Setup and tables

Run this sample schema first; every example and practice question uses it.

```sql
-- shell: sqlite3 app.db
.headers on
.mode box
.tables
.schema emp

PRAGMA foreign_keys = ON;  -- off by default, set per connection

CREATE TABLE dept (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE emp (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  dept_id    INTEGER REFERENCES dept(id) ON DELETE SET NULL,
  salary     INTEGER CHECK (salary > 0),
  manager_id INTEGER REFERENCES emp(id),
  hired      TEXT DEFAULT CURRENT_DATE,
  meta       TEXT
);
INSERT INTO dept(name) VALUES ('Eng'), ('Sales'), ('HR');
INSERT INTO emp(id,name,dept_id,salary,manager_id,hired,meta) VALUES
 (1,'Ada',1,120,NULL,'2022-03-01','{"skills":["c++","sql"]}'),
 (2,'Linus',1,100,1,'2023-06-15','{"skills":["c"]}'),
 (3,'Grace',1,100,1,'2024-01-10',NULL),
 (4,'Alan',2,90,1,'2023-02-01',NULL),
 (5,'Edsger',NULL,95,4,'2025-05-20',NULL);
```

| Tool | What it does | Reach for it when |
| --- | --- | --- |
| `INTEGER`, `REAL`, `TEXT`, `BLOB` | Storage types | Defining columns |
| `PRIMARY KEY` | Unique row identity | Every table |
| `NOT NULL`, `UNIQUE`, `CHECK`, `DEFAULT` | Guard the data | A rule must always hold |
| `REFERENCES` | Foreign key | Rows point to other rows |
| `STRICT` (after the closing bracket) | Enforces column types | You want type errors, not silent storage |

```sql
ALTER TABLE emp ADD COLUMN email TEXT;
ALTER TABLE emp RENAME COLUMN email TO mail;
ALTER TABLE emp DROP COLUMN mail;
-- DROP TABLE name;  removes a table and its data
```

## Read, write, filter, group

| Clause | What it does | Reach for it when |
| --- | --- | --- |
| `WHERE` | Filters rows | Before grouping |
| `LIKE`, `IN`, `BETWEEN`, `IS NULL` | Match patterns, lists, ranges, missing values | Building filters |
| `ORDER BY ... LIMIT ... OFFSET` | Sorts and pages | Top N, pagination |
| `DISTINCT` | Removes duplicates | Listing unique values |
| `GROUP BY` | One row per group | "per department", "for each" |
| `HAVING` | Filters groups | Condition on `COUNT`, `SUM`, `AVG` |
| `CASE` | If/else inside a query | Labels and buckets |

```sql
SELECT name, salary FROM emp
WHERE salary BETWEEN 90 AND 110 AND name LIKE '%a%'
ORDER BY salary DESC, name LIMIT 10;

SELECT dept_id, COUNT(*) AS n, AVG(salary) AS avg_sal
FROM emp GROUP BY dept_id HAVING COUNT(*) >= 2;

SELECT name, CASE WHEN salary >= 100 THEN 'high' ELSE 'normal' END AS band
FROM emp;

INSERT INTO dept(name) VALUES ('Ops') RETURNING id;
UPDATE emp SET salary = salary + 5 WHERE id = 3 RETURNING *;
DELETE FROM dept WHERE name = 'Ops';

-- upsert
INSERT INTO dept(name) VALUES ('Eng') ON CONFLICT(name) DO NOTHING;
INSERT INTO dept(id,name) VALUES (3,'People')
  ON CONFLICT(id) DO UPDATE SET name = excluded.name;
```

The write examples change the data. Reload the sample schema before the practice questions.

## 1. Joins

**Spot it:** "with their department", "who never", "including those without".

**The idea:** match rows from two tables on a condition. `INNER` keeps matches only. `LEFT` keeps every left row. `RIGHT` and `FULL` (3.39+) keep the right or both sides. `CROSS` makes every combination.

```sql
SELECT e.name, d.name AS dept
FROM emp e INNER JOIN dept d ON d.id = e.dept_id;
```

| name | dept |
| --- | --- |
| Ada | Eng |
| Linus | Eng |
| Grace | Eng |
| Alan | Sales |

**Second example:** count well-paid people, keeping empty departments.

```sql
SELECT d.name, COUNT(e.id) AS n
FROM dept d LEFT JOIN emp e ON e.dept_id = d.id AND e.salary > 95
GROUP BY d.id;
```

| name | n |
| --- | --- |
| Eng | 3 |
| Sales | 0 |
| HR | 0 |

**What breaks it:** moving `e.salary > 95` into `WHERE` drops Sales and HR, so the left join acts like an inner join.

**Practise:**

- [ ] Practice questions 1, 2 and 4
- [ ] List every pair of employees in the same department, each pair once

## 2. Group by

**Spot it:** "for each", "per department", "more than N times".

**The idea:** collapse rows into groups, then aggregate. `WHERE` filters rows before; `HAVING` filters groups after.

```sql
SELECT dept_id, COUNT(*) AS n, SUM(salary) AS total
FROM emp GROUP BY dept_id;
```

| dept_id | n | total |
| --- | --- | --- |
| NULL | 1 | 95 |
| 1 | 3 | 320 |
| 2 | 1 | 90 |

**Second example:** `SELECT COUNT(*), COUNT(dept_id) FROM emp;` gives 5 and 4, because `COUNT(column)` skips `NULL`.

**What breaks it:** selecting a column that is neither grouped nor aggregated. SQLite allows it and picks a value from some row.

**Practise:**

- [ ] Practice question 3
- [ ] Find salaries that more than one person earns

## 3. Window functions

**Spot it:** "rank", "top N in each", "running", "compared with the previous".

**The idea:** `OVER (PARTITION BY ... ORDER BY ...)` calculates across related rows without collapsing them. Use `LAG` and `LEAD` for neighbours, `NTILE` for buckets, `ROWS BETWEEN` for moving frames.

```sql
SELECT name, salary,
  ROW_NUMBER() OVER w AS rn,
  RANK()       OVER w AS rnk,
  DENSE_RANK() OVER w AS dense
FROM emp
WINDOW w AS (ORDER BY salary DESC);
```

| name | salary | rn | rnk | dense |
| --- | --- | --- | --- | --- |
| Ada | 120 | 1 | 1 | 1 |
| Linus | 100 | 2 | 2 | 2 |
| Grace | 100 | 3 | 2 | 2 |
| Edsger | 95 | 4 | 4 | 3 |
| Alan | 90 | 5 | 5 | 4 |

**Second example:** change from the previous hire, and a moving average.

```sql
SELECT name,
  salary - LAG(salary) OVER (ORDER BY hired) AS diff,
  AVG(salary) OVER (ORDER BY hired
                    ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS moving_avg
FROM emp;
```

**What breaks it:** filtering a window result in `WHERE`. Wrap it in a CTE and filter outside. `ROW_NUMBER` also orders ties arbitrarily unless you add a tie-breaker.

**Practise:**

- [ ] Practice questions 6 and 7
- [ ] Number the hires within each department by date

## 4. Indexes

**Spot it:** "slow", "large table", "searched often".

**The idea:** a sorted lookup structure. It speeds reads and costs space and write time.

```sql
CREATE INDEX idx_emp_dept_sal ON emp(dept_id, salary);
EXPLAIN QUERY PLAN SELECT * FROM emp WHERE dept_id = 1;
```

| Filter | Plan |
| --- | --- |
| `dept_id = 1`, before the index | `SCAN emp` |
| `dept_id = 1`, after the index | `SEARCH emp USING INDEX` |
| `salary = 100`, after the index | `SCAN emp` |

**Second example:** partial and expression indexes.

```sql
CREATE INDEX idx_emp_high ON emp(salary) WHERE salary > 100;
CREATE INDEX idx_emp_lname ON emp(lower(name));
```

**What breaks it:** skipping the leftmost column of a composite index, wrapping a column in a function without an expression index, or `LIKE '%abc'`.

**Practise:**

- [ ] Explain why the `salary = 100` filter scans
- [ ] Say when adding an index would hurt
- [ ] Choose an index for `WHERE manager_id = ? ORDER BY hired`

## 5. CTEs

**Spot it:** "first calculate, then compare", "everyone under this manager".

**The idea:** `WITH` names a subquery so a long query reads in steps. A recursive CTE repeats until no new rows appear.

```sql
WITH s AS (
  SELECT dept_id, SUM(salary) AS total FROM emp
  WHERE dept_id IS NOT NULL GROUP BY dept_id
)
SELECT d.name, s.total FROM s JOIN dept d ON d.id = s.dept_id
WHERE s.total > (SELECT AVG(total) FROM s);
```

| name | total |
| --- | --- |
| Eng | 320 |

**Second example:** generate a number series.

```sql
WITH RECURSIVE n(i) AS (
  SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10
)
SELECT i FROM n;
```

**What breaks it:** a recursive CTE with no stopping condition, or data containing a cycle.

**Practise:**

- [ ] Practice question 8
- [ ] List everyone who reports to Ada, directly or indirectly

## 6. Subqueries and set operations

**Spot it:** "has at least one", "in this list but not that one".

**The idea:** `EXISTS` tests for a matching row. `UNION`, `UNION ALL`, `INTERSECT` and `EXCEPT` combine results with the same number of columns.

```sql
SELECT name FROM dept d
WHERE EXISTS (SELECT 1 FROM emp e WHERE e.dept_id = d.id);

SELECT id FROM dept EXCEPT SELECT dept_id FROM emp;
```

**What breaks it:** `NOT IN` returns no rows if the subquery contains a `NULL`. Prefer `NOT EXISTS`.

## 7. Transactions, views and triggers

**Spot it:** "all or nothing", "reuse this query", "keep a log".

**The idea:** a transaction groups writes, a view saves a query, a trigger runs when data changes.

```sql
BEGIN;
  UPDATE emp SET salary = salary - 5 WHERE id = 1;
  SAVEPOINT s1;
  UPDATE emp SET salary = salary + 5 WHERE id = 2;
  ROLLBACK TO s1;   -- undoes only the second update
COMMIT;

CREATE VIEW eng AS SELECT * FROM emp WHERE dept_id = 1;

CREATE TABLE log (msg TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TRIGGER salary_log AFTER UPDATE OF salary ON emp
BEGIN
  INSERT INTO log(msg) VALUES (OLD.name || ': ' || OLD.salary || ' -> ' || NEW.salary);
END;

PRAGMA journal_mode = WAL;  -- readers don't block the writer
```

**What breaks it:** long open transactions block other writers.

## Functions, dates, JSON and gotchas

| Group | Functions |
| --- | --- |
| Text | `length`, `lower`, `upper`, `trim`, `substr`, `replace`, `instr`, `\|\|` |
| Numbers | `abs`, `round`, `random` |
| Missing values | `coalesce`, `ifnull`, `nullif` |
| Aggregates | `count`, `sum`, `avg`, `min`, `max`, `group_concat` |
| Dates | `date`, `datetime`, `strftime`, `julianday` |
| JSON | `json_extract`, `->>` (3.38+), `json_each` |

```sql
SELECT date('now', 'start of month', '+1 month', '-1 day');  -- month end
SELECT name, julianday('now') - julianday(hired) AS days FROM emp;
SELECT name, meta ->> '$.skills[0]' FROM emp;
SELECT e.name, j.value FROM emp e, json_each(e.meta, '$.skills') j;

-- full-text search
CREATE VIRTUAL TABLE docs USING fts5(body);
SELECT * FROM docs WHERE docs MATCH 'sqlite';
```

| Gotcha | What to do |
| --- | --- |
| `5/2` gives `2` | Use `5/2.0` |
| `NULL = NULL` is not true | Use `IS NULL` |
| Types are flexible by default | Use `STRICT` tables |
| No dedicated date type | Store ISO text, `YYYY-MM-DD` |
| Foreign keys are off by default | `PRAGMA foreign_keys = ON` |
| One writer at a time | Keep transactions short, use WAL |
| String-built queries allow SQL injection | Use parameters (`?`) |

## Practice questions

Solve each on the freshly loaded sample schema before opening the answers.

- [ ] 1. List every employee with their department name, including those without one.
- [ ] 2. Find departments with no employees.
- [ ] 3. Show headcount and average salary for departments with at least 2 people.
- [ ] 4. Find employees who earn more than their manager.
- [ ] 5. Find the second highest salary.
- [ ] 6. Get the top 2 salary levels in each department.
- [ ] 7. Show a running salary total by hire date.
- [ ] 8. Print the management tree with each person's depth.

### Answers

```sql
-- 1
SELECT e.name, d.name FROM emp e LEFT JOIN dept d ON d.id = e.dept_id;
-- 2  → HR
SELECT d.name FROM dept d LEFT JOIN emp e ON e.dept_id = d.id
WHERE e.id IS NULL;
-- 3
SELECT dept_id, COUNT(*), AVG(salary) FROM emp
WHERE dept_id IS NOT NULL GROUP BY dept_id HAVING COUNT(*) >= 2;
-- 4  → Edsger
SELECT e.name FROM emp e JOIN emp m ON m.id = e.manager_id
WHERE e.salary > m.salary;
-- 5  → 100
SELECT MAX(salary) FROM emp WHERE salary < (SELECT MAX(salary) FROM emp);
-- 6
WITH r AS (
  SELECT name, dept_id, salary,
    DENSE_RANK() OVER (PARTITION BY dept_id ORDER BY salary DESC) AS rnk
  FROM emp WHERE dept_id IS NOT NULL
)
SELECT * FROM r WHERE rnk <= 2;
-- 7
SELECT name, hired, SUM(salary) OVER (ORDER BY hired) AS total FROM emp;
-- 8
WITH RECURSIVE t(id, name, lvl) AS (
  SELECT id, name, 0 FROM emp WHERE manager_id IS NULL
  UNION ALL
  SELECT e.id, e.name, t.lvl + 1 FROM emp e JOIN t ON e.manager_id = t.id
)
SELECT name, lvl FROM t ORDER BY lvl, id;
```

## The order SQL runs in

1. `FROM` and joins
2. `WHERE`
3. `GROUP BY`
4. `HAVING`
5. `SELECT`, including window functions
6. `DISTINCT`
7. `ORDER BY`
8. `LIMIT`

## How to practise

Take one section at a time. Before writing a query, say what one row of the answer stands for. Then run it and check the row count.

## Where the bank uses these

| Tool | In the bank |
| --- | --- |
| `CHECK`, `typeof(...) = 'integer'` | every money column in `db/schema.sql` |
| `LEFT JOIN` | `src/account-history.mjs`, `findRepeat` in `src/atm.mjs` |
| `UNION ALL` + `ORDER BY ... LIMIT` | `src/account-history.mjs`: entries, sent and received in one list, 20 at a time |
| `COALESCE(SUM(...), 0)` | `src/check-log.mjs`, `src/approval.mjs` |
| `CASE` | `src/check-log.mjs` (a withdrawal counts as minus), `src/login.mjs` |
| Index | `db/schema.sql`: one account's history without reading the whole bank |
| Partial index (`WHERE` after the index) | `withdrawals_waiting`, `entries_not_approved`, `transfers_not_approved` |
| Upsert (`ON CONFLICT`) | `src/limits.mjs` (counting tries), `src/create-user.mjs` (who was first), `src/login.mjs` (wrong passwords per address, with `DO UPDATE ... WHERE`) |
| `group_concat`, `printf`, `GROUP BY` | `openInvestigations` in `src/deposit.mjs`: totals per currency for the staff |
| `INSERT ... SELECT ... WHERE NOT EXISTS` | `src/deposit.mjs`: one investigation, even with 4 servers at once |
| `RETURNING` | `src/login.mjs`, `src/approval.mjs`, `src/create-user.mjs` |
| Trigger | `db/schema.sql`: logs are never changed or deleted, a withdrawal is decided once |
| Transaction | `change()` in `src/db.mjs`, with `BEGIN IMMEDIATE` |
| `PRAGMA journal_mode = WAL` | `src/db.mjs`: people can read while somebody writes |
| `PRAGMA user_version` | `db/schema.sql` and `src/db.mjs`: the server refuses old tables |
| Dates (`datetime('now', '+5 minutes')`) | `src/guard.mjs` (logins), `src/login.mjs` (the 15 minutes) |
| Parameters (`?`) | every query in `src/` |

Not used yet: window functions, CTEs, views, JSON, full-text search.

## Limits of this sheet

The sample data is tiny, so query plans and speed on large tables will differ. The index section is simplified. Check the version notes if your SQLite is older.

Format modelled on [nicnonac's SQL cheat sheet](https://nicnonac.com/guides/sql-cheat-sheet/); examples use this sheet's own SQLite data.
