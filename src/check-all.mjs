import { checkDebt, checkLog } from './check-log.mjs';
import { db } from './db.mjs';
import { exchanged } from './exchange.mjs';

// Everything at once, for npm run check and the staff page: every account and loan with its log, every exchange with
// its rate, every withdrawal with its end. checked: how many accounts.
// All of it reads the bank of ONE moment. Otherwise a payment in between would look like a mistake
export function checkAllAccounts() {
  db.exec('BEGIN');
  try {
    return lookAtEverything();
  } finally {
    db.exec('ROLLBACK'); // only read, so there is nothing to save
  }
}

function lookAtEverything() {
  const accounts = db.prepare('SELECT id, balance FROM accounts').all();
  const wrong = [];
  const look = (check) => {
    try {
      check();
    } catch (error) {
      wrong.push(error.message);
    }
  };
  for (const { id, balance } of accounts) look(() => checkLog(id, balance));
  for (const loan of db.prepare('SELECT id, amount, state, remaining, paid FROM loans').all()) look(() => checkDebt(loan));
  for (const { id } of db.prepare('SELECT DISTINCT loan_id AS id FROM loan_moves WHERE loan_id NOT IN (SELECT id FROM loans)').all()) {
    wrong.push(`loan ${id}: its log is there, but the loan is gone`);
  }
  return { checked: accounts.length, wrong: [...wrong, ...wrongExchanges(), ...wrongWithdrawals()] };
}

// What the customer got must be what the rate of that exchange gives, to the last kuruş
function wrongExchanges() {
  const all = db.prepare(`
    SELECT exchanges.id, from_amount AS given, to_amount AS got, a.currency AS fromCurrency, b.currency AS toCurrency, rate.currency, rate.buy, rate.sell
    FROM exchanges LEFT JOIN exchange_rates AS rate ON rate.id = rate_id JOIN accounts AS a ON a.id = from_account_id JOIN accounts AS b ON b.id = to_account_id
  `).all();
  return all.flatMap((row) => {
    if (row.currency === null || ![`TRY ${row.currency}`, `${row.currency} TRY`].includes(`${row.fromCurrency} ${row.toCurrency}`)) {
      return [`exchange ${row.id}: ${row.fromCurrency} to ${row.toCurrency}, but its rate is for ${row.currency ?? 'nothing'}`];
    }
    const right = exchanged(row.given, row.fromCurrency, row);
    return right === row.got ? [] : [`exchange ${row.id}: the customer got ${row.got}, but its rate gives ${right}`];
  });
}

// Jammed: the money is back, once, on the same account. Paid or on hold: it is not
function wrongWithdrawals() {
  return db.prepare(`
    SELECT entry_id AS id, state, out.account_id AS account, out.amount, back.account_id AS backAccount, back.amount AS backAmount
    FROM withdrawals JOIN entries AS out ON out.id = entry_id LEFT JOIN entries AS back ON back.cancels = entry_id
    WHERE (state = 'jammed') <> (back.id IS NOT NULL) OR back.amount <> out.amount OR back.account_id <> out.account_id
  `).all().map((row) => (row.backAmount === null
    ? `withdrawal ${row.id}: it jammed, but the money never came back`
    : `withdrawal ${row.id}: it is ${row.state} with ${row.amount} from account ${row.account}, but ${row.backAmount} came back to account ${row.backAccount}`));
}
