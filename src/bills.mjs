import { BankError } from './bank-error.mjs';
import { checkBoss } from './boss.mjs';
import { change, db } from './db.mjs';
import { checkNotSavings } from './savings.mjs';
import { logStaff } from './staff-log.mjs';
import { checkNotTerm } from './term-deposits.mjs';
import { transfer } from './transfer.mjs';

// A company (electricity, internet) is a normal customer whose account the bank checked and put on a list.
// So a bill is a normal transfer with all its rules, and the customer number stands in the note.
// digits: how long the customer numbers of this company are, so a missing digit is noticed

// Only a boss puts a company on the list: every customer trusts what is on it
export async function addCompany(staffId, accountId, digits) {
  if (!Number.isInteger(digits) || digits < 4 || digits > 12) throw new BankError('a customer number can have 4 to 12 digits');
  await change(() => {
    checkBoss(staffId);
    const account = db.prepare(`
      SELECT accounts.status, currency, user_id, users.status AS user_status, name FROM accounts JOIN users ON users.id = user_id WHERE accounts.id = ?
    `).get(accountId);
    if (account === undefined) throw new BankError('account not found');
    if (account.status !== 'active' || account.user_status !== 'active') throw new BankError('account is closed');
    if (account.currency !== 'TRY') throw new BankError('bills are paid in lira, this account has another currency');
    checkNotSavings(accountId);
    checkNotTerm(accountId);
    db.prepare(`
      INSERT INTO companies (account_id, digits, staff_id) VALUES (?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET digits = excluded.digits, staff_id = excluded.staff_id, status = 'active'
    `).run(accountId, digits, staffId);
    logStaff(staffId, 'company added', `account ${accountId}, numbers with ${digits} digits`, account.user_id);
  });
}

// Taking one off the list is always allowed: it only makes things safer
export async function endCompany(staffId, accountId) {
  await change(() => {
    const { changes } = db.prepare("UPDATE companies SET status = 'closed' WHERE account_id = ? AND status = 'active'").run(accountId);
    if (changes === 0) throw new BankError('this company is not on the list');
    const { user_id: userId } = db.prepare('SELECT user_id FROM accounts WHERE id = ?').get(accountId);
    logStaff(staffId, 'company ended', `account ${accountId}`, userId);
  });
}

const ON_THE_LIST = "companies.status = 'active' AND accounts.status = 'active' AND users.status = 'active'";
const everyCompany = () => db.prepare(`
  SELECT account_id AS id, name, digits FROM companies JOIN accounts ON accounts.id = account_id JOIN users ON users.id = user_id WHERE ${ON_THE_LIST} ORDER BY name, account_id
`).all();

// lastNumber: the number this customer paid for the last time, so nobody types it twice
export function listCompanies(userId) {
  const last = db.prepare(`
    SELECT note FROM transfers JOIN accounts ON accounts.id = sender_account_id JOIN transfer_notes ON transfer_id = transfers.id
    WHERE user_id = ? AND receiver_account_id = ? AND note GLOB 'No. [0-9]*' ORDER BY number DESC LIMIT 1
  `);
  return everyCompany().map((company) => {
    const number = last.get(userId, company.id)?.note.slice(4);
    return { ...company, lastNumber: isNumber(number, company.digits) ? number : null };
  });
}
export const staffCompanies = everyCompany;

// A monthly bill is a standing order to a company. Its number stands in the note, like in a single payment
export const billNote = (number) => `No. ${number}`;
export function checkBill(companyId, number) {
  const company = everyCompany().find(({ id }) => id === companyId);
  if (company === undefined) throw new BankError('this company is not on the list');
  if (!isNumber(number, company.digits)) throw new BankError(`the customer number must have ${company.digits} digits`);
}

const isNumber = (number, digits) => typeof number === 'string' && /^[0-9]+$/.test(number) && number.length === digits;

export async function payBill(userId, { senderId, companyId, number, amount, shownBalance, requestId }, checkApproval) {
  // The same message again after the company left the list: the money did move, so the answer must not be an error
  const paid = typeof requestId === 'string' && Number.isSafeInteger(companyId)
    && db.prepare('SELECT 1 FROM transfers WHERE sender_account_id = ? AND receiver_account_id = ? AND request_id = ?').get(senderId, companyId, requestId) !== undefined;
  if (!paid) checkBill(companyId, number);
  return transfer(userId, senderId, companyId, amount, shownBalance, requestId, checkApproval, billNote(number), 'bills');
}
