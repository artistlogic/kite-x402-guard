/**
 * Error hierarchy used by the guard.
 *
 * InputError means the local caller supplied files or flags that cannot be
 * processed. Protocol errors (ChallengeError / PaymentError) mean an untrusted
 * x402 object did not pass validation. LedgerError and RpcError describe
 * storage or node failures that must never be interpreted as a successful
 * payment check.
 */
export class GuardError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class InputError extends GuardError {}

export class ChallengeError extends GuardError {}

export class PaymentError extends GuardError {}

export class LedgerError extends GuardError {}

export class RpcError extends GuardError {}
