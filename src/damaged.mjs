// A bank.db that is not a (whole) SQLite file any more: a broken disk, or a power cut in a bad moment.
// Used by everything that opens the bank first, so the person reads what to do and not SQLite's own words

const CORRUPT = 11;
const NOT_A_DATABASE = 26;

export const isDamaged = (error) => error.code === 'ERR_SQLITE_ERROR' && [CORRUPT, NOT_A_DATABASE].includes(error.errcode & 0xff);

export const DAMAGED = process.env.TEST_BANK === '1'
  ? 'The test bank is damaged. Nothing was changed. Delete the folder db\\test and start test-bank.bat again.'
  : 'The bank is damaged. Nothing was changed. Go back to a backup: double-click db\\restore-backup.bat (the damaged bank is kept too).';
