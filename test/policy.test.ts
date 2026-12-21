import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { InputError } from "../src/errors.js";
import {
  findAssetPolicy,
  parsePolicy,
  payeeAllowed,
  policyHasBudgets,
} from "../src/policy.js";
import { TESTNET, makePolicy, makePolicyInput } from "./helpers.js";

describe("guard policy validation", () => {
  it("parses a valid policy and defaults optional safety caps", () => {
    const payer = Wallet.createRandom().address;
    const payee = Wallet.createRandom().address;
    const raw = makePolicyInput(payer, payee);
    const limits = raw.limits as Record<string, Record<string, unknown>>;
    const assetLimit = limits[`${TESTNET.network}:${TESTNET.asset}`];
    delete assetLimit?.maxChallengeTimeoutSeconds;
    delete assetLimit?.maxAuthorizationLifetimeSeconds;
    const policy = parsePolicy(raw);
    const parsedLimit = findAssetPolicy(policy, TESTNET.network, TESTNET.asset);
    expect(policy.payer).toBe(payer);
    expect(policy.clockSkewSeconds).toBe(30);
    expect(parsedLimit?.maxChallengeTimeoutSeconds).toBe(300);
    expect(parsedLimit?.maxAuthorizationLifetimeSeconds).toBe(300);
    expect(parsedLimit?.maxPerPayment).toBe("5000000000000000");
    expect(parsedLimit?.budgets.map((budget) => budget.id)).toEqual([
      "daily",
      "monthly",
    ]);
  });

  it("normalizes allowed addresses and asset keys", () => {
    const payer = Wallet.createRandom().address.toLowerCase();
    const payee = Wallet.createRandom().address.toLowerCase();
    const policy = makePolicy(payer, payee);
    expect(policy.payer.startsWith("0x")).toBe(true);
    expect(payeeAllowed(policy, payee.toUpperCase().replace("0X", "0x"))).toBe(true);
    expect(payeeAllowed(policy, Wallet.createRandom().address)).toBe(false);
    expect(findAssetPolicy(policy, TESTNET.network, TESTNET.asset.toLowerCase())).toBeDefined();
  });

  it("rejects unknown fields to avoid silently ignored safety settings", () => {
    const payer = Wallet.createRandom().address;
    const raw = makePolicyInput(payer, Wallet.createRandom().address);
    raw.dailyLimit = "1";
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });

  it("rejects a zero payer address", () => {
    const raw = makePolicyInput(
      "0x0000000000000000000000000000000000000000",
      Wallet.createRandom().address,
    );
    expect(() => parsePolicy(raw)).toThrow(InputError);
  });

  it("rejects an empty payee allowlist", () => {
    const raw = makePolicyInput(Wallet.createRandom().address, Wallet.createRandom().address);
    raw.allowedPayees = [];
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });

  it("rejects a non-canonical asset for a Kite network", () => {
    const payer = Wallet.createRandom().address;
    const raw = makePolicyInput(payer, Wallet.createRandom().address);
    const limits = raw.limits as Record<string, unknown>;
    limits[`${TESTNET.network}:0x1111111111111111111111111111111111111111`] =
      limits[`${TESTNET.network}:${TESTNET.asset}`];
    delete limits[`${TESTNET.network}:${TESTNET.asset}`];
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });

  it("rejects duplicate budget ids across assets", () => {
    const payer = Wallet.createRandom().address;
    const raw = makePolicyInput(payer, Wallet.createRandom().address);
    const limits = raw.limits as Record<string, Record<string, unknown>>;
    const assetLimit = limits[`${TESTNET.network}:${TESTNET.asset}`]!;
    assetLimit.budgets = [
      { id: "same", window: "day", limit: "1" },
      { id: "same", window: "month", limit: "1" },
    ];
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });

  it("rejects invalid budget windows and limits", () => {
    const payer = Wallet.createRandom().address;
    const raw = makePolicyInput(payer, Wallet.createRandom().address);
    const limits = raw.limits as Record<string, Record<string, unknown>>;
    const assetLimit = limits[`${TESTNET.network}:${TESTNET.asset}`]!;
    assetLimit.budgets = [{ id: "bad", window: "week", limit: "1" }];
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
    assetLimit.budgets = [{ id: "bad", window: "day", limit: "0" }];
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });

  it("rejects resource hosts containing a scheme, port, or wildcard", () => {
    for (const host of ["https://api.example.com", "api.example.com:443", "*.example.com"]) {
      const raw = makePolicyInput(
        Wallet.createRandom().address,
        Wallet.createRandom().address,
        { allowedResourceHosts: [host] },
      );
      expect(() => parsePolicy(raw)).toThrowError(
        expect.objectContaining({ code: "invalid_policy" }),
      );
    }
  });

  it("accepts a localhost or IPv4 host allowlist", () => {
    const raw = makePolicyInput(
      Wallet.createRandom().address,
      Wallet.createRandom().address,
      { allowedResourceHosts: ["localhost", "127.0.0.1"] },
    );
    const policy = parsePolicy(raw);
    expect(policy.allowedResourceHosts).toEqual(["localhost", "127.0.0.1"]);
  });

  it("reports whether budgets exist", () => {
    const policy = makePolicy(Wallet.createRandom().address, Wallet.createRandom().address);
    expect(policyHasBudgets(policy)).toBe(true);
  });

  it("rejects non-integer and out-of-range caps", () => {
    const payer = Wallet.createRandom().address;
    const raw = makePolicyInput(payer, Wallet.createRandom().address);
    const limits = raw.limits as Record<string, Record<string, unknown>>;
    const assetLimit = limits[`${TESTNET.network}:${TESTNET.asset}`]!;
    assetLimit.maxChallengeTimeoutSeconds = 0;
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
    assetLimit.maxChallengeTimeoutSeconds = 300;
    assetLimit.maxAuthorizationLifetimeSeconds = 86401;
    expect(() => parsePolicy(raw)).toThrowError(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });
});
