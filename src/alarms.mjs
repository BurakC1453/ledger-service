import { BankError } from './bank-error.mjs';
import { change, db } from './db.mjs';
import { checkText } from './notes.mjs';
import { logStaff } from './staff-log.mjs';

// Everything a night found wrong. It stays until a staff member says what it was: a mistake that is gone
// the next morning by itself would be seen by nobody

const NEW_PER_NIGHT = 100; // a damaged log could give thousands
const OPEN_SHOWN = 50;
const ANSWERED_SHOWN = 20;
const open = 'FROM alarms WHERE id NOT IN (SELECT alarm_id FROM alarm_answers)';
const cut = (text) => [...text].slice(0, 200).join('');

// Use it inside the change() that saves the night. The same text only once, so an answered one does not come back
export function addAlarms(day, wrong) {
  const add = db.prepare('INSERT OR IGNORE INTO alarms (day, text) VALUES (?, ?)');
  let added = 0;
  for (const text of wrong) {
    if (added === NEW_PER_NIGHT) break;
    added += Number(add.run(day, cut(text)).changes);
  }
}

export const countOpenAlarms = () => db.prepare(`SELECT COUNT(*) AS n ${open}`).get().n;

// The open ones first, who waits longest at the top, then the last answers
export function listAlarms() {
  return {
    waiting: countOpenAlarms(),
    open: db.prepare(`SELECT id, day, text ${open} ORDER BY id LIMIT ${OPEN_SHOWN}`).all(),
    answered: db.prepare(`
      SELECT alarms.id, day, alarms.text, users.name AS staff, alarm_answers.text AS answer, alarm_answers.created_date AS date
      FROM alarm_answers JOIN alarms ON alarms.id = alarm_id JOIN users ON users.id = staff_id
      ORDER BY alarm_answers.created_date DESC, alarm_id DESC LIMIT ${ANSWERED_SHOWN}
    `).all(),
  };
}

// One answer for each, and it stays. It goes into the staff log, where somebody else looks at it
export async function answerAlarm(staffId, alarmId, text) {
  const answer = checkText(text, 'answer', 150);
  if (answer === null || [...answer].length < 3) throw new BankError('please write what it was, 3 to 150 letters');
  await change(() => {
    if (db.prepare('SELECT 1 FROM alarms WHERE id = ?').get(alarmId) === undefined) throw new BankError('there is no mistake with this number');
    if (db.prepare('SELECT 1 FROM alarm_answers WHERE alarm_id = ?').get(alarmId) !== undefined) throw new BankError('somebody has already answered this', 409);
    db.prepare('INSERT INTO alarm_answers (alarm_id, staff_id, text) VALUES (?, ?, ?)').run(alarmId, staffId, answer);
    logStaff(staffId, 'alarm answered', cut(`alarm ${alarmId}: ${answer}`));
  });
}
