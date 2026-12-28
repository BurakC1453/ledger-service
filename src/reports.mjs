import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { freezeAll } from './freeze.mjs';
import { fingerprint } from './guard.mjs';
import { notify } from './notifications.mjs';
import { gavePassword, lastReset } from './password-reset.mjs';
import { logLook, logMoney, logStaff } from './staff-log.mjs';

// "This wasn't me." A customer sees a payment or a withdrawal somebody else made. In one step everything of theirs is frozen,
// every other device is logged out, and the staff sees it. No money comes back by itself: the bank can't know who is right

const DAYS = 90;
const PER_DAY = 10;
const SHOWN = 50;
const ANSWERED_SHOWN = 10;

// Every payment to somebody else and every withdrawal, except a jammed one: that money is back.
// ref: what the customer's page calls it. Our own number stays here, it would tell how busy the bank is
const MOVES = `(
  SELECT number, sender_account_id AS account_id, 'sent:' || request_id AS ref, 'sent' AS type, amount, approved, transfers.created_date AS date,
    receiver_account_id AS to_account, theirs.user_id AS to_user, NULL AS atm_id
  FROM transfers JOIN accounts AS mine ON mine.id = sender_account_id JOIN accounts AS theirs ON theirs.id = receiver_account_id WHERE mine.user_id <> theirs.user_id
  UNION ALL
  SELECT number, account_id, 'cash:' || atm_id || ':' || request_id, 'withdrawal', amount, approved, entries.created_date, NULL, NULL, atm_id
  FROM entries JOIN withdrawals ON entry_id = entries.id WHERE state <> 'jammed'
)`;
const inTime = `date > datetime('now', '-${DAYS} days')`;

// For the history: ref = what the button sends. state: 'can', or what became of it. null = there is no button
export function reportOf(accountId, number) {
  const row = db.prepare(`
    SELECT ref, ${inTime} AS in_time, payment_reports.id, answer FROM ${MOVES} AS moves
    LEFT JOIN payment_reports ON payment_reports.number = moves.number LEFT JOIN report_answers ON report_id = payment_reports.id
    WHERE moves.number = ? AND account_id = ?
  `).get(number, accountId);
  if (row === undefined || (row.id === null && !row.in_time)) return null;
  return { ref: row.ref, state: row.id === null ? 'can' : row.answer ?? 'reported' };
}

// No password: when a phone is stolen every second counts, and a thief who freezes everything only helps
export async function report(userId, accountId, ref, token) {
  await change(() => {
    const move = typeof ref !== 'string' ? undefined : db.prepare(`SELECT number, amount, ${inTime} AS in_time FROM ${MOVES} WHERE account_id = ? AND ref = ?`).get(accountId, ref);
    if (move === undefined) throw new BankError("this payment can't be reported");
    // The same message again. Nothing is frozen a second time: maybe the customer unfroze it on purpose
    if (db.prepare('SELECT 1 FROM payment_reports WHERE number = ?').get(move.number) !== undefined) return;
    if (!move.in_time) throw new BankError(`a payment can be reported for ${DAYS} days, please go to the bank`);
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM payment_reports WHERE user_id = ? AND created_date > datetime('now', '-1 day')").get(userId);
    if (n >= PER_DAY) throw new BankError(`you can report at most ${PER_DAY} payments in 24 hours, please go to the bank`);

    db.prepare('INSERT INTO payment_reports (number, user_id) VALUES (?, ?)').run(move.number, userId);
    freezeAll(userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, fingerprint(token));
    notify(userId, 'reported', { accountId, amount: move.amount });
  });
}

const LIST = `
  SELECT payment_reports.id, payment_reports.user_id AS userId, users.name, users.username, payment_reports.created_date AS reported,
    moves.type, moves.amount, accounts.currency, moves.account_id AS accountId, moves.date, moves.approved,
    moves.to_account AS toAccount, receiver.name AS toName, moves.to_user AS toUser, atms.id AS atm, atms.place,
    (SELECT COUNT(DISTINCT other.user_id) FROM payment_reports AS other JOIN transfers ON transfers.number = other.number JOIN accounts AS got ON got.id = receiver_account_id
      WHERE got.user_id = moves.to_user AND other.user_id <> payment_reports.user_id) AS others,
    answer, answerer.name AS answeredBy, report_answers.created_date AS answered
  FROM payment_reports JOIN ${MOVES} AS moves ON moves.number = payment_reports.number JOIN accounts ON accounts.id = moves.account_id JOIN users ON users.id = payment_reports.user_id
  LEFT JOIN users AS receiver ON receiver.id = moves.to_user LEFT JOIN atms ON atms.id = moves.atm_id
  LEFT JOIN report_answers ON report_id = payment_reports.id LEFT JOIN users AS answerer ON answerer.id = report_answers.staff_id`;

export const waitingReports = () => db.prepare('SELECT COUNT(*) AS n FROM payment_reports WHERE id NOT IN (SELECT report_id FROM report_answers)').get().n;

// For the staff: the ones that wait, the oldest first, and the last answers. That somebody read them is written down before they see them.
// passwordFrom: who of the staff gave this customer a new password shortly before. mayAnswer: it was not me
export async function listReports(staffId) {
  const show = (row) => ({ ...row, approved: row.approved === 1, passwordFrom: null, passwordDate: null, ...lastReset(row.userId), mayAnswer: row.answer === null && !gavePassword(staffId, row.userId) });
  const open = db.prepare(`${LIST} WHERE answer IS NULL ORDER BY payment_reports.id LIMIT ${SHOWN}`).all().map(show);
  const answered = db.prepare(`${LIST} WHERE answer IS NOT NULL ORDER BY answered DESC, payment_reports.id DESC LIMIT ${ANSWERED_SHOWN}`).all().map(show);
  for (const row of [...open, ...answered]) await logLook(staffId, `reported payment ${row.id}`, row.userId);
  return { open, answered };
}

// come: "please come to the bank". yours: "it was made with your password", only if that is true. One answer, and it stays
export async function answerReport(staffId, id, answer) {
  if (answer !== 'come' && answer !== 'yours') throw new BankError('the answer must be come or yours');
  await change(() => {
    const row = Number.isSafeInteger(id) ? db.prepare(`${LIST} WHERE payment_reports.id = ?`).get(id) : undefined;
    if (row === undefined) throw new BankError('there is no reported payment with this number');
    // Whoever gave this customer a password could have made the payment
    if (gavePassword(staffId, row.userId)) throw new BankError('you gave this customer a new password in the last 30 days, so somebody else has to answer', 403);
    if (row.answer !== null) throw new BankError('somebody has already answered this', 409);
    if (answer === 'yours' && row.approved !== 1) throw new BankError('nobody typed the password for this payment, so the bank can\'t say that');
    db.prepare('INSERT INTO report_answers (report_id, staff_id, answer) VALUES (?, ?, ?)').run(id, staffId, answer);
    logStaff(staffId, 'report answered', `reported payment ${id}, ${logMoney(row.amount, row.currency)}: ${answer === 'come' ? 'please come to the bank' : 'made with the password'}`, row.userId);
    notify(row.userId, `report ${answer}`, { accountId: row.accountId, amount: row.amount });
  });
}
