import { BankError } from './bank-error.mjs';

// Free text a customer types: a note on a transfer, or a name for an account. '' or nothing = none.
// Letters, numbers, signs and spaces (two spaces become one). No invisible characters: some of them turn text around,
// so "001" could look like "100"
export function checkText(text, what, max) {
  if (text === undefined || text === null) return null;
  if (typeof text !== 'string') throw new BankError(`the ${what} is not valid`);
  const clean = text.normalize('NFC').trim().replace(/ +/g, ' ');
  if (clean === '') return null;
  if ([...clean].length > max || !/^[\p{L}\p{M}\p{N}\p{P}\p{S}]+( [\p{L}\p{M}\p{N}\p{P}\p{S}]+)*$/u.test(clean)) {
    throw new BankError(`the ${what} can be at most ${max} letters, numbers and signs`);
  }
  return clean;
}
