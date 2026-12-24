import { setUpThisAtm } from './atm.mjs';
import { BankError } from './bank-error.mjs';
import { checkLog, nextNumber } from './check-log.mjs';
import { change, db } from './db.mjs';
import { notify } from './notifications.mjs';
import { checkRequestId } from './receipt.mjs';
import { logMoney, logStaff } from './staff-log.mjs';

// The ATM tells what happened: 'paid' = the cash came out, 'jammed' = it didn't.
// If it never tells (power cut), the money stays on hold until the bank's staff has counted the machine
export async function atmResult(atmId, requestId, result) {
  checkRequestId(requestId);
  // Only the machine that did the withdrawal finds it here
  const entry = db.prepare("SELECT id FROM entries WHERE atm_id = ? AND request_id = ? AND type = 'withdrawal'").get(atmId, requestId);
  if (entry === undefined) throw new BankError('withdrawal not found');
  return finishWithdrawal(entry.id, result, 'atm');
}

// decidedBy: 'atm' or 'staff'. staffId: which staff member, null = a command on the server
export async function finishWithdrawal(entryId, result, decidedBy, staffId = null) {
  if (result !== 'paid' && result !== 'jammed') throw new BankError('the result must be paid or jammed');

  return change(() => {
    const withdrawal = db.prepare(`
      SELECT state, account_id, atm_id, amount, currency, user_id FROM withdrawals JOIN entries ON entries.id = entry_id JOIN accounts ON accounts.id = account_id WHERE entry_id = ?
    `).get(entryId);
    if (withdrawal === undefined) throw new BankError('withdrawal not found');
    // Nobody checks their own machine. A command on the server always works, or a bank with one staff member could never decide
    if (decidedBy === 'staff' && staffId !== null && setUpThisAtm(staffId, withdrawal.atm_id)) {
      throw new BankError(`you set up this ATM, so somebody else has to decide. On the server: npm run atm paid ${entryId}   or   npm run atm jammed ${entryId}`, 403);
    }
    // The first answer counts. The same one again is fine, the money doesn't move again
    if (withdrawal.state === result) return result;
    if (withdrawal.state !== 'waiting') throw new BankError(`this withdrawal was already finished: ${withdrawal.state}`, 409);

    db.prepare('UPDATE withdrawals SET state = ?, decided_by = ?, decided_date = CURRENT_TIMESTAMP WHERE entry_id = ?')
      .run(result, decidedBy, entryId);
    if (result === 'jammed') giveBack(entryId, withdrawal);
    if (decidedBy === 'staff') {
      logStaff(staffId, 'money on hold', `withdrawal ${entryId}, ${logMoney(withdrawal.amount, withdrawal.currency)}: ${result === 'paid' ? 'the cash came out' : 'jammed, the money went back'}`, withdrawal.user_id);
    }
    return result;
  });
}

// The log is never changed: the withdrawal stays, and a new row brings the money back.
// Works for a closed account too, because it's the customer's own money
function giveBack(entryId, { account_id: accountId, atm_id: atmId, amount }) {
  const { balance, user_id: userId } = db.prepare('SELECT balance, user_id FROM accounts WHERE id = ?').get(accountId);
  checkLog(accountId, balance);

  const newBalance = balance + amount;
  if (!Number.isSafeInteger(newBalance)) throw new BankError('the balance would be too high');
  db.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(newBalance, accountId);
  // An ATM can't send a receipt number with ":", so this one is never taken
  db.prepare(`
    INSERT INTO entries (number, account_id, atm_id, request_id, type, cancels, amount, balance_before, balance_after)
    VALUES (?, ?, ?, ?, 'money back', ?, ?, ?, ?)
  `).run(nextNumber(), accountId, atmId, `cancels:${entryId}`, entryId, amount, balance, newBalance);
  notify(userId, 'money back', { accountId, amount });
}

// For the ATM page, oldest first. Only the last 15 minutes: later nobody stands at the machine any more,
// and then only the staff decides, after counting it
export function comingOut(atmId, userId) {
  return db.prepare(`
    SELECT request_id AS requestId, amount, currency, account_id AS accountId
    FROM withdrawals JOIN entries ON entries.id = entry_id JOIN accounts ON accounts.id = account_id
    WHERE state = 'waiting' AND atm_id = ? AND user_id = ? AND entries.created_date > strftime('%Y-%m-%d %H:%M:%f', 'now', '-15 minutes')
    ORDER BY entry_id
  `).all(atmId, userId);
}

// Everything that is on hold, oldest first. mayDecide: false = this staff member set up the machine
export function waitingWithdrawals(staffId = null) {
  return db.prepare(`
    SELECT entry_id AS id, atms.place, atm_id, request_id, account_id, currency, amount, entries.created_date AS date
    FROM withdrawals JOIN entries ON entries.id = entry_id JOIN atms ON atms.id = atm_id JOIN accounts ON accounts.id = account_id
    WHERE state = 'waiting' ORDER BY entry_id
  `).all().map((row) => ({ ...row, mayDecide: staffId === null || !setUpThisAtm(staffId, row.atm_id) }));
}
