import { describe, expect, it } from "vitest";
import { Interface, Signature } from "ethers";
import {
  EIP3009_TRANSFER_ABI,
  verifySettlementTransaction,
  type SettlementReservation,
} from "../src/rpc.js";
import {
  TESTNET,
  makeFakeRpc,
  makeFixture,
  randomHex,
} from "./helpers.js";

function reservationFor(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  overrides: Partial<SettlementReservation> = {},
): SettlementReservation {
  const authorization = fixture.payment.payload.authorization;
  return {
    network: TESTNET.network,
    asset: TESTNET.asset,
    payer: authorization.from,
    payTo: authorization.to,
    amount: authorization.value,
    nonce: authorization.nonce,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
    signature: fixture.payment.payload.signature,
    ...overrides,
  };
}

describe("Kite settlement transaction verification", () => {
  it("verifies a successful direct EIP-3009 transfer with a matching log", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 2,
    });
    expect(report.ok).toBe(true);
    expect(report.reason).toBe("settled");
    expect(report.chainId).toBe(TESTNET.chainId);
    expect(report.confirmations).toBe(3);
    expect(report.signatureMatched).toBe(true);
    expect(report.transferLogMatched).toBe(true);
    expect(report.canonicalBlock).toBe(true);
    expect(report.amount).toBe(fixture.requirement.amount);
  });

  it("supports the bytes-signature EIP-3009 overload", async () => {
    const fixture = await makeFixture();
    const authorization = fixture.payment.payload.authorization;
    const transferInterface = new Interface(EIP3009_TRANSFER_ABI);
    const txInput = transferInterface.encodeFunctionData(
      "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)",
      [
        authorization.from,
        authorization.to,
        BigInt(authorization.value),
        BigInt(authorization.validAfter),
        BigInt(authorization.validBefore),
        authorization.nonce,
        fixture.payment.payload.signature,
      ],
    );
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { txInput },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.ok).toBe(true);
    expect(report.signatureMatched).toBe(true);
  });

  it("rejects an RPC on the wrong Kite network", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { chainId: 2366 },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.ok).toBe(false);
    expect(report.reason).toBe("chain_id_mismatch");
  });

  it("rejects reverted transactions", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { status: "0x0" },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.reason).toBe("transaction_reverted");
    expect(report.ok).toBe(false);
  });

  it("rejects a transaction sent to a different contract", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { txTo: "0x1111111111111111111111111111111111111111" },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.reason).toBe("transaction_target_mismatch");
  });

  it("rejects a receipt without the matching Transfer log", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { logs: [] },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.reason).toBe("transfer_log_missing");
    expect(report.transferLogMatched).toBe(false);
  });

  it("rejects a receipt with fewer confirmations than requested", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { receiptBlockNumber: 100, blockNumber: 100 },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 2,
    });
    expect(report.reason).toBe("confirmations_insufficient");
    expect(report.confirmations).toBe(1);
  });

  it("rejects a receipt whose block is no longer canonical", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { canonicalBlockHash: randomHex(32) },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.reason).toBe("block_mismatch");
    expect(report.canonicalBlock).toBe(false);
  });

  it("rejects an authorization whose amount differs from the reservation", async () => {
    const fixture = await makeFixture();
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture, { amount: "2" }),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.reason).toBe("authorization_mismatch");
  });

  it("rejects calldata that carries a different EIP-3009 signature", async () => {
    const fixture = await makeFixture();
    const authorization = fixture.payment.payload.authorization;
    const original = fixture.payment.payload.signature;
    const tamperedSignature = `0x${original[2] === "0" ? "1" : "0"}${original.slice(3)}`;
    const signature = Signature.from(tamperedSignature);
    const transferInterface = new Interface(EIP3009_TRANSFER_ABI);
    const txInput = transferInterface.encodeFunctionData(
      "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
      [
        authorization.from,
        authorization.to,
        BigInt(authorization.value),
        BigInt(authorization.validAfter),
        BigInt(authorization.validBefore),
        authorization.nonce,
        signature.v,
        signature.r,
        signature.s,
      ],
    );
    const fake = await makeFakeRpc({
      payment: fixture.payment,
      asset: TESTNET.asset,
      options: { txInput },
    });
    const report = await verifySettlementTransaction({
      rpc: fake.rpc,
      reservation: reservationFor(fixture),
      txHash: fake.txHash,
      minConfirmations: 1,
    });
    expect(report.reason).toBe("settlement_signature_mismatch");
    expect(report.signatureMatched).toBe(false);
  });
});
