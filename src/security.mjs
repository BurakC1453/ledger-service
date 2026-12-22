import { approve } from './approval.mjs';
import { BankError } from './bank-error.mjs';
import { isBoss } from './boss.mjs';
import { checkNewPassword } from './create-user.mjs';
import { change, db } from './db.mjs';
import { fingerprint } from './guard.mjs';
import { notify } from './notifications.mjs';
import { checkPassword, hashPassword } from './password.mjs';

// Who am I, and where am I logged in? here = the device that asks
export function me(userId, token) {
  const user = db.prepare('SELECT username, name, role, created_date AS since, id IN (SELECT user_id FROM password_resets WHERE changed = 0) AS mustChange FROM users WHERE id = ?').get(userId);
  const devices = db.prepare(`
    SELECT started_at AS since, token_hash = :here AS here FROM sessions
    WHERE user_id = :userId AND expires_at > datetime('now') AND started_at > datetime('now', '-8 hours')
    ORDER BY here DESC, started_at DESC
  `).all({ userId, here: fingerprint(token) });
  return { ...user, mustChange: user.mustChange === 1, boss: user.role === 'staff' && isBoss(userId), devices: devices.map(({ since, here }) => ({ since, here: here === 1 })) };
}

// A thief with the open page doesn't know the old password, so they can't lock the customer out.
// After a change every other device is logged out: that's the reason most people change it
export async function changePassword(userId, token, oldPassword, newPassword) {
  const user = db.prepare('SELECT username, name, role, password_hash FROM users WHERE id = ?').get(userId);
  await approve(userId, token, oldPassword);
  checkNewPassword(newPassword, user.username, user.name);
  if (await checkPassword(newPassword, user.password_hash)) throw new BankError('the new password is the same as the old one');
  const newHash = await hashPassword(newPassword);

  await change(() => {
    // Two changes at the same moment: only the first one still finds the old password
    const { changes } = db.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?').run(newHash, userId, user.password_hash);
    if (changes === 0) throw new BankError('the password was just changed somewhere else', 409);
    if (user.role === 'customer') notify(userId, 'password changed');
    db.prepare('UPDATE password_resets SET changed = 1 WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, fingerprint(token));
  });
}

export async function endOtherSessions(userId, token) {
  await change(() => db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, fingerprint(token)));
}
