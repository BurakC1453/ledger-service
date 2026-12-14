import { BankError } from './bank-error.mjs';

// Only so many messages per minute from one address
export function rateLimit(max) {
  const counts = new Map();
  setInterval(() => counts.clear(), 60_000).unref();

  return (req, res, next) => {
    const count = (counts.get(req.ip) ?? 0) + 1;
    counts.set(req.ip, count);
    if (count > max) throw new BankError('too many tries, please wait a minute', 429);
    next();
  };
}
