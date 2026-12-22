import { BankError } from './bank-error.mjs';
import { checkLog } from './check-log.mjs';
import { change, db } from './db.mjs';
import { checkNotFrozen } from './freeze.mjs';
import { closeLoansOf } from './loans.mjs';
import { checkInterestPaid } from './savings.mjs';
import { checkNoTermsFrom } from './term-deposits.mjs';

// Closed, never deleted: the log stays. Only an empty account, so no money can disappear with it.
// Money on hold may still come back (a jammed ATM), so that has to be decided first
export async function closeAccount(accountId) {
  await change(() => {
    const account = db.prepare('SELECT balance, status FROM accounts WHERE id = ?').get(accountId);
    if (account.status !== 'active') throw new BankError('account is closed');
    checkNotFrozen(accountId);
    if (account.balance !== 0) throw new BankError('please move the money out first, only an empty account can be closed');
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM withdrawals JOIN entries ON entries.id = entry_id WHERE account_id = ? AND state = 'waiting'").get(accountId);
    if (n > 0) throw new BankError('a withdrawal of this account is still on hold, please wait until it is decided');
    checkInterestPaid(accountId);
    checkNoTermsFrom(accountId);
    closeLoansOf(accountId);
    checkLog(accountId, account.balance);
    db.prepare("UPDATE accounts SET status = 'closed' WHERE id = ?").run(accountId);
    db.prepare("UPDATE standing_orders SET status = 'closed' WHERE sender_account_id = ?").run(accountId);
    db.prepare("UPDATE money_requests SET status = 'cancelled' WHERE receiver_account_id = ? AND status = 'waiting'").run(accountId);
    db.prepare('DELETE FROM savings_goals WHERE account_id = ?').run(accountId);
  });
}
