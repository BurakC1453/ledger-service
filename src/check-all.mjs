import { checkDebt, checkLog } from './check-log.mjs';
import { isDamaged } from './damaged.mjs';
import { db } from './db.mjs';
import { exchanged } from './exchange.mjs';
import { checkSeals } from './seal.mjs';
import { checkTerm } from './term-deposits.mjs';

// Everything at once, for npm run check and the staff page: every account and loan with its log, every exchange with
// its rate, every withdrawal with its end, every time deposit with the transfer that filled it,
// and the seals of all nights. checked: how many accounts.
// All of it reads the bank of ONE moment. Otherwise a payment in between would look like a mistake
export function checkAllAccounts() {
  db.exec('BEGIN');
  try {
    return lookAtEverything();
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK'); // only read, so there is nothing to save
  }
}

// Somebody may have written a number into the file that JavaScript can't count with. Then .all() would stop the whole
// check, so everything is read as BigInt, and what fits becomes a normal number again
function read(sql) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  const small = (value) => (typeof value === 'bigint' && Number.isSafeInteger(Number(value)) ? Number(value) : value);
  return statement.all().map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, small(value)])));
}

function lookAtEverything() {
  const wrong = [];
  // One mistake must not hide the others, so each one is only written down. A damaged file is something else: nothing in it can be believed
  const look = (what, rows, check) => {
    for (const row of rows) {
      const name = `${what} ${row.id}`;
      try {
        if (Object.values(row).some((value) => typeof value === 'bigint')) throw new Error('a number in it is too big to be real');
        check(row);
      } catch (error) {
        if (isDamaged(error)) throw error;
        wrong.push(error.message.startsWith(name) ? error.message : `${name}: ${error.message}`);
      }
    }
  };
  const accounts = read('SELECT id, balance FROM accounts');
  look('account', accounts, ({ id, balance }) => checkLog(id, balance));
  look('loan', read('SELECT id, amount, state, remaining, paid FROM loans'), checkDebt);
  look('loan', read('SELECT DISTINCT loan_id AS id FROM loan_moves WHERE loan_id NOT IN (SELECT id FROM loans)'), () => { throw new Error('its log is there, but the loan is gone'); });
  look('exchange', read(`
    SELECT exchanges.id, from_amount AS given, to_amount AS got, a.currency AS fromCurrency, b.currency AS toCurrency, rate.currency, rate.buy, rate.sell
    FROM exchanges LEFT JOIN exchange_rates AS rate ON rate.id = rate_id JOIN accounts AS a ON a.id = from_account_id JOIN accounts AS b ON b.id = to_account_id
  `), checkExchange);
  look('withdrawal', read(`
    SELECT entry_id AS id, state, out.account_id AS account, out.amount, back.account_id AS backAccount, back.amount AS backAmount
    FROM withdrawals JOIN entries AS out ON out.id = entry_id LEFT JOIN entries AS back ON back.cancels = entry_id
    WHERE (state = 'jammed') <> (back.id IS NOT NULL) OR back.amount <> out.amount OR back.account_id <> out.account_id
  `), wrongWithdrawal);
  look('time deposit', read('SELECT account_id AS id, * FROM term_deposits'), checkTerm);
  wrong.push(...checkSeals());
  return { checked: accounts.length, wrong };
}

// What the customer got must be what the rate of that exchange gives, to the last kuruş
function checkExchange(row) {
  if (row.currency === null || ![`TRY ${row.currency}`, `${row.currency} TRY`].includes(`${row.fromCurrency} ${row.toCurrency}`)) {
    throw new Error(`${row.fromCurrency} to ${row.toCurrency}, but its rate is for ${row.currency ?? 'nothing'}`);
  }
  const right = exchanged(row.given, row.fromCurrency, row);
  if (right !== row.got) throw new Error(`the customer got ${row.got}, but its rate gives ${right}`);
}

// Jammed: the money is back, once, on the same account. Paid or on hold: it is not. Only wrong ones come here
function wrongWithdrawal(row) {
  throw new Error(row.backAmount === null
    ? 'it jammed, but the money never came back'
    : `it is ${row.state} with ${row.amount} from account ${row.account}, but ${row.backAmount} came back to account ${row.backAccount}`);
}
