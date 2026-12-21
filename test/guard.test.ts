import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import {
  buildLedgerReport,
  checkPayment,
  confirmSettlement,
  releaseReservation,
  reservePayment,
} from "../src/guard.js";
import { LedgerStore } from "../src/ledger.js";
import { PaymentError } from "../src/errors.js";
import { parseSettlementResponse } from "../src/payment.js";
import {
  makeFakeRpc,
  makeFixture,
  makePolicy,
  signPayment,
  TESTNET,
} from "./helpers.js";

const temporaryDirectories: string[] = [];

async function makeLedger(): Promise<LedgerStore> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "kite-x402-guard-"));
  temporaryDirectories.push(directory);
  return new LedgerStore(path.join(directory, "ledger.jsonl"));
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("payer-side preflight", () => {
  it("passes a signed testnet payment and exposes budget headroom", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(true);
    expect(report.reason).toBe("ok");
    expect(report.selectedIndex).toBe(0);
    expect(report.selected).toMatchObject({
      network: TESTNET.network,
      symbol: "pieUSD",
      amountDecimal: "0.001",
    });
    expect(report.payment).toMatchObject({
      signatureValid: true,
      authorizationValid: true,
      signer: fixture.wallet.address,
    });
    expect(report.budgets).toHaveLength(2);
    expect(report.budgets?.every((budget) => !budget.exceeded)).toBe(true);
    expect(report.paymentSent).toBe(false);
  });

  it("selects a compliant option without requiring a signature", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(true);
    expect(report.selectedIndex).toBe(0);
    expect(report.payment).toBeUndefined();
    expect(report.warnings.join(" ")).toContain("No payment payload was supplied");
  });

  it("rejects a per-payment amount above the policy cap", async () => {
    const fixture = await makeFixture({ maxPerPayment: "1" });
    const ledger = await makeLedger();
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain(
      "per_payment_limit_exceeded",
    );
  });

  it("rejects a payee outside the allowlist", async () => {
    const fixture = await makeFixture();
    const policy = makePolicy(
      fixture.wallet.address,
      Wallet.createRandom().address,
    );
    const report = await checkPayment({
      policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger: await makeLedger(),
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain("payee_not_allowed");
  });

  it("rejects a tampered EIP-712 signature", async () => {
    const fixture = await makeFixture();
    const raw = JSON.parse(JSON.stringify(fixture.payment)) as typeof fixture.payment;
    const last = raw.payload.signature.at(-1) === "0" ? "1" : "0";
    raw.payload.signature = `${raw.payload.signature.slice(0, -1)}${last}`;
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: raw,
      ledger: await makeLedger(),
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain(
      "invalid_payment_signature",
    );
  });

  it("fails closed when a budget policy has no ledger", async () => {
    const fixture = await makeFixture();
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain("ledger_required");
  });

  it("rejects a payment accepted object that is absent from the challenge", async () => {
    const fixture = await makeFixture();
    const raw = JSON.parse(JSON.stringify(fixture.payment)) as typeof fixture.payment;
    raw.accepted = { ...raw.accepted, amount: "2" };
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: raw,
      ledger: await makeLedger(),
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(false);
    expect(report.reason).toBe("accepted_requirements_mismatch");
  });

  it("rejects a payment whose accepted option has a different resource", async () => {
    const fixture = await makeFixture();
    const raw = JSON.parse(JSON.stringify(fixture.payment)) as typeof fixture.payment;
    raw.resource = { url: "https://other.example.com/v1/weather" };
    const report = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: raw,
      ledger: await makeLedger(),
      nowMs: fixture.nowMs,
    });
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain("resource_mismatch");
  });
});

describe("reservation, budget and settlement state machine", () => {
  it("reserves once and rejects replay of the same authorization", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const first = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(first.ok).toBe(true);
    expect(first.ledger.written).toBe(true);
    expect(first.ledger.reservationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const second = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(second.ok).toBe(false);
    expect(second.ledger.written).toBe(false);
    expect(second.issues.map((issue) => issue.code)).toContain(
      "authorization_already_reserved",
    );
  });

  it("enforces the UTC daily budget across different nonces", async () => {
    const fixture = await makeFixture({ daily: "1500000000000000" });
    const ledger = await makeLedger();
    const first = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(first.ok).toBe(true);

    const secondPayment = await signPayment({
      wallet: fixture.wallet,
      requirement: fixture.requirement,
      nowSeconds: Math.floor(fixture.nowMs / 1000),
    });
    const second = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: secondPayment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(second.ok).toBe(false);
    expect(second.issues.map((issue) => issue.code)).toContain(
      "budget_limit_exceeded",
    );
  });

  it("confirms a valid settlement and moves the reservation to committed", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const reserved = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    const reservationId = reserved.ledger.reservationId!;
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
    });
    const confirmed = await confirmSettlement({
      ledger,
      reservationId,
      rpc: fake.rpc,
      txHash: fake.txHash,
      minConfirmations: 1,
      nowMs: fixture.nowMs + 3_000,
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.reason).toBe("settled");
    expect(confirmed.verification?.confirmations).toBe(3);
    expect(confirmed.verification?.signatureMatched).toBe(true);
    expect(confirmed.verification?.transferLogMatched).toBe(true);
    expect(confirmed.verification?.canonicalBlock).toBe(true);
    expect(confirmed.alreadyCommitted).toBe(false);

    const report = await buildLedgerReport(ledger, fixture.policy, fixture.nowMs);
    expect(report.counts).toEqual({ reserved: 0, committed: 1, released: 0 });
    expect(report.totals[0]).toMatchObject({
      committedDecimal: "0.001",
      activeDecimal: "0.001",
    });

    const again = await confirmSettlement({
      ledger,
      reservationId,
      rpc: fake.rpc,
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(again.ok).toBe(false);
    expect(again.reason).toBe("reservation_already_settled");
  });

  it("does not commit a reservation when the RPC is on the wrong chain", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const reserved = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { chainId: 2366 },
    });
    const confirmed = await confirmSettlement({
      ledger,
      reservationId: reserved.ledger.reservationId!,
      rpc: fake.rpc,
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(confirmed.ok).toBe(false);
    expect(confirmed.reason).toBe("chain_id_mismatch");
    const report = await buildLedgerReport(ledger, fixture.policy, fixture.nowMs);
    expect(report.counts).toEqual({ reserved: 1, committed: 0, released: 0 });
  });

  it("releases an unsettled reservation and refuses to reuse its nonce", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const reserved = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    const released = await releaseReservation({
      ledger,
      reservationId: reserved.ledger.reservationId!,
      reason: "merchant request was cancelled",
      nowMs: fixture.nowMs + 1_000,
    });
    expect(released.ok).toBe(true);
    const report = await buildLedgerReport(ledger, fixture.policy, fixture.nowMs);
    expect(report.counts).toEqual({ reserved: 0, committed: 0, released: 1 });

    const retry = await checkPayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(retry.ok).toBe(false);
    expect(retry.issues.map((issue) => issue.code)).toContain(
      "authorization_already_used",
    );
  });

  it("rejects confirming a committed reservation with a different transaction", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const reserved = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    const reservationId = reserved.ledger.reservationId!;
    const first = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
    });
    const confirmed = await confirmSettlement({
      ledger,
      reservationId,
      rpc: first.rpc,
      txHash: first.txHash,
      minConfirmations: 1,
    });
    expect(confirmed.ok).toBe(true);

    const second = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
    });
    const conflicting = await confirmSettlement({
      ledger,
      reservationId,
      rpc: second.rpc,
      txHash: second.txHash,
      minConfirmations: 1,
    });
    expect(conflicting.ok).toBe(false);
    expect(conflicting.reason).toBe("reservation_already_settled");
  });

  it("reports budget usage from committed/reserved reservations", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const reserved = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(reserved.ok).toBe(true);
    const report = await buildLedgerReport(ledger, fixture.policy, fixture.nowMs);
    expect(report.budgets?.[0]?.budgets[0]).toMatchObject({
      budgetId: "daily",
      window: "day",
      usedDecimal: "0.001",
      remainingDecimal: "0.009",
      limitDecimal: "0.01",
      used: "1000000000000000",
    });
    expect(report.reservations[0]).toMatchObject({
      status: "reserved",
      amountDecimal: "0.001",
      symbol: "pieUSD",
    });
  });

  it("rejects malformed settlement responses before touching the ledger", async () => {
    const fixture = await makeFixture();
    const ledger = await makeLedger();
    const reserved = await reservePayment({
      policy: fixture.policy,
      challenge: fixture.challenge,
      payment: fixture.payment,
      ledger,
      nowMs: fixture.nowMs,
    });
    expect(() =>
      parseSettlementResponse({ success: true, transaction: "0x1234", network: TESTNET.network }),
    ).toThrow(PaymentError);
    const snapshot = await ledger.readSnapshot();
    expect(snapshot.byId.get(reserved.ledger.reservationId!)?.status).toBe("reserved");
  });
});
