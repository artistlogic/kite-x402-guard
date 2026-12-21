import {
  Signature,
  TypedDataEncoder,
  getAddress,
  verifyTypedData,
} from "ethers";
import { PaymentError } from "./errors.js";
import { decodeHeaderCapture } from "./headers.js";
import type { KiteNetwork } from "./networks.js";
import type { PaymentRequirement, ResourceInfo } from "./challenge.js";
import { parsePaymentRequirement } from "./challenge.js";
import type { GuardIssue } from "./types.js";
import {
  isBytes32Hex,
  isCanonicalUint256Decimal,
  isHttpUrl,
  isRecord,
  isSignatureHex,
  normalizeAddress,
  sameAddress,
} from "./validation.js";

export interface PaymentAuthorization {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
}

export interface ExactEip3009Payload {
  signature: string;
  authorization: PaymentAuthorization;
}

export interface PaymentPayload {
  x402Version: 2;
  resource?: ResourceInfo;
  accepted: PaymentRequirement;
  payload: ExactEip3009Payload;
  extensions?: Record<string, unknown>;
}

export interface SettlementResponse {
  success: boolean;
  transaction: string;
  network: string;
  payer?: string;
  amount?: string;
  errorReason?: string;
  errorMessage?: string;
}

export interface PaymentVerification {
  ok: boolean;
  issues: GuardIssue[];
  signer?: string;
  digest?: string;
  validAfter?: string;
  validBefore?: string;
}

export const EIP3009_AUTHORIZATION_TYPES: Record<
  string,
  Array<{ name: string; type: string }>
> = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * Build the exact EIP-712 typed data used to verify an EIP-3009
 * authorization. The domain comes only from the pinned Kite network
 * constants, never from merchant-controlled `extra` metadata.
 */
export function transferAuthorizationTypedData(
  network: KiteNetwork,
  authorization: PaymentAuthorization,
): {
  domain: {
    name: string;
    version: string;
    chainId: number;
    verifyingContract: string;
  };
  types: typeof EIP3009_AUTHORIZATION_TYPES;
  primaryType: "TransferWithAuthorization";
  message: {
    from: string;
    to: string;
    value: bigint;
    validAfter: bigint;
    validBefore: bigint;
    nonce: string;
  };
} {
  return {
    domain: {
      name: network.eip712Name,
      version: network.eip712Version,
      chainId: network.chainId,
      verifyingContract: network.asset,
    },
    types: EIP3009_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: getAddress(authorization.from),
      to: getAddress(authorization.to),
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce,
    },
  };
}

export function parsePaymentPayload(raw: unknown): PaymentPayload {
  if (!isRecord(raw)) {
    throw new PaymentError("invalid_payment", "The payment payload must be a JSON object.");
  }
  if (raw.x402Version !== 2) {
    throw new PaymentError(
      "unsupported_x402_version",
      `Only x402 v2 payment payloads are supported; received version ${String(raw.x402Version)}.`,
    );
  }
  if (!isRecord(raw.accepted)) {
    throw new PaymentError("invalid_payment", "payment.accepted must be an object.");
  }

  let accepted: PaymentRequirement;
  try {
    accepted = parsePaymentRequirement(raw.accepted, 0);
  } catch (error) {
    throw new PaymentError(
      "invalid_payment",
      `payment.accepted is malformed: ${(error as Error).message}`,
    );
  }

  let resource: ResourceInfo | undefined;
  if (raw.resource !== undefined) {
    if (!isRecord(raw.resource) || !isHttpUrl(raw.resource.url)) {
      throw new PaymentError(
        "invalid_payment",
        "payment.resource.url must be an absolute HTTP(S) URL without credentials or a fragment.",
      );
    }
    resource = { ...raw.resource, url: raw.resource.url };
  }

  if (!isRecord(raw.payload)) {
    throw new PaymentError("invalid_payment", "payment.payload must be an object.");
  }
  if ("permit2Authorization" in raw.payload) {
    throw new PaymentError(
      "unsupported_payment_payload",
      "Permit2 payloads are not supported in v0.1; only EIP-3009 authorization is accepted.",
    );
  }
  if (!isRecord(raw.payload.authorization)) {
    throw new PaymentError(
      "unsupported_payment_payload",
      "Only the EIP-3009 authorization payload is supported in v0.1; Permit2 and other payloads are rejected.",
    );
  }
  if (!isSignatureHex(raw.payload.signature)) {
    throw new PaymentError(
      "invalid_payment_signature",
      "payment.payload.signature must be a 65-byte 0x-prefixed signature.",
    );
  }

  const source = raw.payload.authorization;
  const from = normalizeAddress(source.from);
  const to = normalizeAddress(source.to);
  if (!from || !to) {
    throw new PaymentError(
      "invalid_payment",
      "payment.payload.authorization.from and .to must be nonzero EVM addresses.",
    );
  }
  if (!isCanonicalUint256Decimal(source.value)) {
    throw new PaymentError(
      "invalid_payment",
      "payment.payload.authorization.value must be a uint256 decimal string.",
    );
  }
  if (!isCanonicalUint256Decimal(source.validAfter)) {
    throw new PaymentError(
      "invalid_payment",
      "payment.payload.authorization.validAfter must be a uint256 decimal string.",
    );
  }
  if (!isCanonicalUint256Decimal(source.validBefore)) {
    throw new PaymentError(
      "invalid_payment",
      "payment.payload.authorization.validBefore must be a uint256 decimal string.",
    );
  }
  if (!isBytes32Hex(source.nonce)) {
    throw new PaymentError(
      "invalid_payment",
      "payment.payload.authorization.nonce must be a 32-byte hex string.",
    );
  }
  if (raw.extensions !== undefined && !isRecord(raw.extensions)) {
    throw new PaymentError(
      "invalid_payment",
      "payment.extensions must be an object when present.",
    );
  }

  return {
    x402Version: 2,
    ...(resource ? { resource } : {}),
    accepted,
    payload: {
      signature: raw.payload.signature,
      authorization: {
        from,
        to,
        value: source.value,
        validAfter: source.validAfter,
        validBefore: source.validBefore,
        nonce: source.nonce,
      },
    },
    ...(isRecord(raw.extensions) ? { extensions: raw.extensions } : {}),
  };
}

export function parsePaymentInput(text: string): PaymentPayload {
  const decoded = decodeHeaderCapture(text, {
    headerName: "PAYMENT-SIGNATURE",
    label: "payment",
    makeError: (code, message) => new PaymentError(code, message),
  });
  return parsePaymentPayload(decoded);
}

export function parseSettlementResponse(raw: unknown): SettlementResponse {
  if (!isRecord(raw)) {
    throw new PaymentError("invalid_settlement_response", "The settlement response must be an object.");
  }
  if (raw.success !== true) {
    throw new PaymentError(
      "settlement_not_successful",
      `The x402 settlement response did not report success${typeof raw.errorReason === "string" ? ` (${raw.errorReason})` : ""}.`,
    );
  }
  if (typeof raw.transaction !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(raw.transaction)) {
    throw new PaymentError(
      "invalid_settlement_response",
      "settlement.transaction must be a 32-byte 0x-prefixed transaction hash.",
    );
  }
  if (typeof raw.network !== "string" || raw.network.length === 0) {
    throw new PaymentError(
      "invalid_settlement_response",
      "settlement.network must be a non-empty string.",
    );
  }
  let payer: string | undefined;
  if (raw.payer !== undefined) {
    payer = normalizeAddress(raw.payer);
    if (!payer) {
      throw new PaymentError(
        "invalid_settlement_response",
        "settlement.payer must be a nonzero EVM address when present.",
      );
    }
  }
  if (raw.amount !== undefined && !isCanonicalUint256Decimal(raw.amount)) {
    throw new PaymentError(
      "invalid_settlement_response",
      "settlement.amount must be a uint256 decimal string when present.",
    );
  }
  if (raw.errorReason !== undefined && typeof raw.errorReason !== "string") {
    throw new PaymentError(
      "invalid_settlement_response",
      "settlement.errorReason must be a string when present.",
    );
  }
  if (raw.errorMessage !== undefined && typeof raw.errorMessage !== "string") {
    throw new PaymentError(
      "invalid_settlement_response",
      "settlement.errorMessage must be a string when present.",
    );
  }

  return {
    success: true,
    transaction: raw.transaction,
    network: raw.network,
    ...(payer ? { payer } : {}),
    ...(typeof raw.amount === "string" ? { amount: raw.amount } : {}),
    ...(typeof raw.errorReason === "string" ? { errorReason: raw.errorReason } : {}),
    ...(typeof raw.errorMessage === "string" ? { errorMessage: raw.errorMessage } : {}),
  };
}

export function parseSettlementResponseInput(text: string): SettlementResponse {
  const decoded = decodeHeaderCapture(text, {
    headerName: "PAYMENT-RESPONSE",
    label: "settlement response",
    makeError: (code, message) => new PaymentError(code, message),
  });
  return parseSettlementResponse(decoded);
}

export interface VerifyPaymentAuthorizationOptions {
  payment: PaymentPayload;
  network: KiteNetwork;
  nowMs: number;
  clockSkewSeconds: number;
  maxAuthorizationLifetimeSeconds: number;
  expectedPayer: string;
}

/**
 * Verify the EIP-712 signature, payer, expiration, recipient, and amount of an
 * already-signed EIP-3009 authorization. This function never signs or sends.
 */
export function verifyPaymentAuthorization(
  options: VerifyPaymentAuthorizationOptions,
): PaymentVerification {
  const { payment, network, nowMs, clockSkewSeconds, expectedPayer } = options;
  const authorization = payment.payload.authorization;
  const issued: GuardIssue[] = [];
  const add = (code: string, message: string, field?: string): void => {
    issued.push({ code, message, ...(field ? { field } : {}) });
  };

  if (payment.accepted.network !== network.network) {
    add(
      "payment_network_mismatch",
      `Payment accepted network ${payment.accepted.network} does not match ${network.network}.`,
      "payment.accepted.network",
    );
  }
  if (payment.accepted.asset.toLowerCase() !== network.assetLower) {
    add(
      "payment_asset_mismatch",
      `Payment accepted asset ${payment.accepted.asset} is not ${network.asset}.`,
      "payment.accepted.asset",
    );
  }
  if (!sameAddress(payment.accepted.payTo, authorization.to)) {
    add(
      "payment_recipient_mismatch",
      "payment.accepted.payTo does not match authorization.to.",
      "payment.payload.authorization.to",
    );
  }
  if (payment.accepted.amount !== authorization.value) {
    add(
      "payment_amount_mismatch",
      "payment.accepted.amount does not match authorization.value.",
      "payment.payload.authorization.value",
    );
  }
  if (BigInt(authorization.value) === 0n) {
    add(
      "invalid_payment",
      "payment.payload.authorization.value must be greater than zero.",
      "payment.payload.authorization.value",
    );
  }

  const extra = payment.accepted.extra;
  if (extra.name !== network.eip712Name || extra.version !== network.eip712Version) {
    add(
      "payment_domain_mismatch",
      `Payment accepted EIP-712 domain must be ${network.eip712Name} version ${network.eip712Version}.`,
      "payment.accepted.extra",
    );
  }

  if (!sameAddress(authorization.from, expectedPayer)) {
    add(
      "payer_mismatch",
      "The authorization signer and expected payer do not match.",
      "payment.payload.authorization.from",
    );
  }

  let signature: Signature;
  try {
    signature = Signature.from(payment.payload.signature);
  } catch {
    add(
      "invalid_payment_signature",
      "The payment signature is not a valid secp256k1 signature.",
      "payment.payload.signature",
    );
    return { ok: false, issues: issued };
  }
  if (signature.v !== 27 && signature.v !== 28) {
    add(
      "invalid_payment_signature",
      "The payment signature must use recovery id 27 or 28.",
      "payment.payload.signature",
    );
  }
  if (BigInt(signature.s) > SECP256K1_N / 2n) {
    add(
      "invalid_payment_signature",
      "The payment signature has a non-canonical high s value.",
      "payment.payload.signature",
    );
  }

  const typedData = transferAuthorizationTypedData(network, authorization);
  let digest: string | undefined;
  let signer: string | undefined;
  try {
    digest = TypedDataEncoder.hash(
      typedData.domain,
      typedData.types,
      typedData.message,
    );
    signer = verifyTypedData(
      typedData.domain,
      typedData.types,
      typedData.message,
      payment.payload.signature,
    );
  } catch {
    add(
      "invalid_payment_signature",
      "The EIP-712 signature could not be recovered.",
      "payment.payload.signature",
    );
  }

  if (signer && !sameAddress(signer, authorization.from)) {
    add(
      "invalid_payment_signature",
      "The EIP-712 signature does not recover to authorization.from.",
      "payment.payload.signature",
    );
  }

  const nowSec = BigInt(Math.floor(nowMs / 1000));
  const validAfter = BigInt(authorization.validAfter);
  const validBefore = BigInt(authorization.validBefore);
  const skew = BigInt(clockSkewSeconds);

  if (validBefore <= validAfter) {
    add(
      "invalid_authorization_window",
      "authorization.validBefore must be greater than validAfter.",
      "payment.payload.authorization.validBefore",
    );
  }
  if (validAfter > nowSec + skew) {
    add(
      "payment_not_yet_valid",
      "The authorization is not valid yet.",
      "payment.payload.authorization.validAfter",
    );
  }
  if (validBefore <= nowSec) {
    add(
      "payment_expired",
      "The authorization has expired.",
      "payment.payload.authorization.validBefore",
    );
  }
  if (
    validBefore > nowSec &&
    validBefore > nowSec + BigInt(options.maxAuthorizationLifetimeSeconds) + skew
  ) {
    add(
      "payment_lifetime_exceeds_policy",
      `The authorization validity window exceeds the policy cap of ${options.maxAuthorizationLifetimeSeconds} seconds.`,
      "payment.payload.authorization.validBefore",
    );
  }

  const result: PaymentVerification = {
    ok: issued.length === 0,
    issues: issued,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
    ...(signer ? { signer } : {}),
    ...(digest ? { digest } : {}),
  };
  return result;
}
