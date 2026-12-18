import { BankError } from '../src/bank-error.mjs';

// A refused staff command is not a crash: show the reason in one line, nothing was changed.
// Any other error is our own bug, and then the staff needs the whole report
export async function staffCommand(work) {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof BankError)) throw error;
    console.error(`Refused, nothing was changed: ${error.message}`);
    process.exitCode = 1;
  }
}
