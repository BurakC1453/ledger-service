import { BankError } from './bank-error.mjs';

// Every message that moves money has its own receipt number (requestId).
// If the same message comes twice, we notice it and don't move the money again
export function checkRequestId(requestId) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(requestId)) {
    throw new BankError('a receipt number is needed');
  }
}
