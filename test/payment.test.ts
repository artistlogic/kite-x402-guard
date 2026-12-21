import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { PaymentError } from "../src/errors.js";
import { encodeBase64JsonHeader } from "../src/headers.js";
import {
  parsePaymentInput,
  parsePaymentPayload,
  parseSettlementResponse,
  parseSettlementResponseInput,
  verifyPaymentAuthorization,
} from "../src/payment.js";
import { TESTNET, FIXED_NOW_MS, makeFixture, signPayment } from "./helpers.js";

describe("x402 payment payload parsing and EIP-712 verification", () => {
  it("parses a signed EIP-3009 payment and verifies it", async () => {
    const fixture = await makeFixture();
    const payment = parsePaymentPayload(JSON.parse(JSON.stringify(fixture.payment)));
    const verification = verifyPaymentAuthorization({
      payment,
      network: TESTNET,
      nowMs: fixture.nowMs,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.ok).toBe(true);
    expect(verification.issues).toEqual([]);
    expect(verification.signer).toBe(fixture.wallet.address);
    expect(verification.digest).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("parses the raw base64 PAYMENT-SIGNATURE header and captured request headers", async () => {
    const fixture = await makeFixture();
    const header = encodeBase64JsonHeader(fixture.payment);
    expect(parsePaymentInput(header).payload.authorization.from).toBe(fixture.wallet.address);
    const capture = JSON.stringify({
      headers: { "PAYMENT-SIGNATURE": header },
    });
    expect(parsePaymentInput(capture).x402Version).toBe(2);
  });

  it("rejects a non-v2 payment payload", async () => {
    const fixture = await makeFixture();
    expect(() => parsePaymentPayload({ ...fixture.payment, x402Version: 1 })).toThrowError(
      expect.objectContaining({ code: "unsupported_x402_version" }),
    );
  });

  it("rejects Permit2-style payloads in v0.1", async () => {
    const fixture = await makeFixture();
    const raw = JSON.parse(JSON.stringify(fixture.payment)) as Record<string, unknown>;
    (raw.payload as Record<string, unknown>) = {
      signature: (fixture.payment.payload as unknown as { signature: string }).signature,
      permit2Authorization: {},
    };
    expect(() => parsePaymentPayload(raw)).toThrowError(
      expect.objectContaining({ code: "unsupported_payment_payload" }),
    );
  });

  it("rejects a malformed signature string", async () => {
    const fixture = await makeFixture();
    const raw = JSON.parse(JSON.stringify(fixture.payment)) as {
      payload: { signature: string };
    };
    raw.payload.signature = "0x1234";
    expect(() => parsePaymentPayload(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_payment_signature" }),
    );
  });

  it("rejects a signature made by a different key", async () => {
    const fixture = await makeFixture();
    const other = await signPayment({
      wallet: Wallet.createRandom(),
      requirement: fixture.requirement,
      nowSeconds: Math.floor(fixture.nowMs / 1000),
    });
    const tampered = {
      ...fixture.payment,
      payload: {
        ...fixture.payment.payload,
        signature: other.payload.signature,
      },
    };
    const verification = verifyPaymentAuthorization({
      payment: tampered,
      network: TESTNET,
      nowMs: fixture.nowMs,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.ok).toBe(false);
    expect(verification.issues.map((issue) => issue.code)).toContain(
      "invalid_payment_signature",
    );
  });

  it("rejects an expired authorization", async () => {
    const fixture = await makeFixture();
    const validBefore = String(Math.floor(fixture.nowMs / 1000) + 60);
    const payment = await signPayment({
      wallet: fixture.wallet,
      requirement: fixture.requirement,
      nowSeconds: Math.floor(fixture.nowMs / 1000),
      validBefore,
    });
    const verification = verifyPaymentAuthorization({
      payment,
      network: TESTNET,
      nowMs: fixture.nowMs + 61_000,
      clockSkewSeconds: 0,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.issues.map((issue) => issue.code)).toContain("payment_expired");
  });

  it("rejects an authorization whose validAfter is in the future", async () => {
    const fixture = await makeFixture();
    const nowSeconds = Math.floor(fixture.nowMs / 1000);
    const payment = await signPayment({
      wallet: fixture.wallet,
      requirement: fixture.requirement,
      nowSeconds,
      validAfter: String(nowSeconds + 120),
    });
    const verification = verifyPaymentAuthorization({
      payment,
      network: TESTNET,
      nowMs: fixture.nowMs,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.issues.map((issue) => issue.code)).toContain(
      "payment_not_yet_valid",
    );
  });

  it("rejects an authorization lifetime longer than the configured cap", async () => {
    const fixture = await makeFixture();
    const payment = await signPayment({
      wallet: fixture.wallet,
      requirement: fixture.requirement,
      nowSeconds: Math.floor(fixture.nowMs / 1000),
      validBefore: String(Math.floor(fixture.nowMs / 1000) + 600),
    });
    const verification = verifyPaymentAuthorization({
      payment,
      network: TESTNET,
      nowMs: fixture.nowMs,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.issues.map((issue) => issue.code)).toContain(
      "payment_lifetime_exceeds_policy",
    );
  });

  it("rejects a different expected payer", async () => {
    const fixture = await makeFixture();
    const verification = verifyPaymentAuthorization({
      payment: fixture.payment,
      network: TESTNET,
      nowMs: fixture.nowMs,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: Wallet.createRandom().address,
    });
    expect(verification.issues.map((issue) => issue.code)).toContain("payer_mismatch");
  });

  it("rejects accepted metadata that disagrees with the signed authorization", async () => {
    const fixture = await makeFixture();
    const payment = parsePaymentPayload(JSON.parse(JSON.stringify(fixture.payment)));
    payment.accepted = { ...payment.accepted, amount: "2" };
    const verification = verifyPaymentAuthorization({
      payment,
      network: TESTNET,
      nowMs: fixture.nowMs,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.issues.map((issue) => issue.code)).toContain(
      "payment_amount_mismatch",
    );
  });

  it("parses a successful PAYMENT-RESPONSE and rejects an unsuccessful one", () => {
    const response = {
      success: true,
      transaction: `0x${"11".repeat(32)}`,
      network: TESTNET.network,
      payer: Wallet.createRandom().address,
      amount: "1000000000000000",
    };
    expect(parseSettlementResponse(response)).toMatchObject({
      success: true,
      network: TESTNET.network,
    });
    expect(parseSettlementResponseInput(encodeBase64JsonHeader(response)).success).toBe(true);
    expect(() => parseSettlementResponse({ ...response, success: false })).toThrow(
      PaymentError,
    );
    expect(parseSettlementResponseInput(
      JSON.stringify({
        status: 200,
        headers: { "PAYMENT-RESPONSE": encodeBase64JsonHeader(response) },
      }),
    ).transaction).toBe(response.transaction);
  });

  it("uses the real time only when explicitly provided to this check", async () => {
    const fixture = await makeFixture();
    const verification = verifyPaymentAuthorization({
      payment: fixture.payment,
      network: TESTNET,
      nowMs: FIXED_NOW_MS,
      clockSkewSeconds: 30,
      maxAuthorizationLifetimeSeconds: 300,
      expectedPayer: fixture.wallet.address,
    });
    expect(verification.ok).toBe(true);
  });
});
