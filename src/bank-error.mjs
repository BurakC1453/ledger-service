// An error the customer may see, like "not enough balance".
// Any other error is a problem in our own code, and the server keeps its details secret.
export class BankError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
