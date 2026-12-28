import { BankError } from '../src/bank-error.mjs';
import { logNumber } from '../src/staff-log.mjs';

// "1900.50" or "1900,50" -> 190050. Whole numbers only, never a double
export function kurusFrom(text) {
  const match = /^(\d{1,13})(?:[.,](\d{1,2}))?$/.exec(text ?? '');
  if (match === null) throw new BankError('write the amounts like 1900 or 1900.50');
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

export const amountText = (kurus) => `${kurus < 0 ? '-' : ''}${logNumber(Math.abs(kurus))}`;

// What a count found, loud enough for the black window
export const foundText = (difference) => (difference === 0 ? 'nothing missing' : `${amountText(Math.abs(difference))} ${difference < 0 ? 'MISSING' : 'too much'}`);
