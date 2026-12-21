import { describe, expect, it } from "vitest";
import {
  acceptedMatchesRequirement,
  parseChallengeInput,
  parsePaymentRequired,
  sameRequirement,
  summarizeChallenge,
  type PaymentRequired,
} from "../src/challenge.js";
import { ChallengeError } from "../src/errors.js";
import { encodeBase64JsonHeader } from "../src/headers.js";
import { TESTNET, makeChallenge, makeRequirement } from "./helpers.js";

describe("x402 challenge parsing", () => {
  it("parses a valid v2 challenge with resource metadata", () => {
    const requirement = makeRequirement();
    const challenge = parsePaymentRequired(makeChallenge(requirement));
    expect(challenge.x402Version).toBe(2);
    expect(challenge.accepts).toHaveLength(1);
    expect(challenge.accepts[0]?.amount).toBe(requirement.amount);
    expect(challenge.resource?.url).toBe("https://api.example.com/v1/weather");
  });

  it("accepts a raw base64 PAYMENT-REQUIRED header", () => {
    const challenge = makeChallenge(makeRequirement());
    const header = encodeBase64JsonHeader(challenge);
    expect(parseChallengeInput(header).accepts).toHaveLength(1);
  });

  it("accepts a captured HTTP 402 response", () => {
    const challenge = makeChallenge(makeRequirement());
    const capture = JSON.stringify({
      status: 402,
      headers: { "PAYMENT-REQUIRED": encodeBase64JsonHeader(challenge) },
    });
    expect(parseChallengeInput(capture).accepts).toHaveLength(1);
  });

  it("rejects a capture with a non-402 status", () => {
    const challenge = makeChallenge(makeRequirement());
    const capture = JSON.stringify({
      status: 200,
      headers: { "PAYMENT-REQUIRED": encodeBase64JsonHeader(challenge) },
    });
    expect(() => parseChallengeInput(capture)).toThrowError(
      expect.objectContaining({ code: "unexpected_status" }),
    );
  });

  it("rejects a capture without the required header", () => {
    const capture = JSON.stringify({ status: 402, headers: {} });
    expect(() => parseChallengeInput(capture)).toThrowError(
      expect.objectContaining({ code: "missing_header" }),
    );
  });

  it("rejects malformed base64", () => {
    expect(() => parseChallengeInput("not-base64!!!")).toThrowError(
      expect.objectContaining({ code: "invalid_header" }),
    );
  });

  it("rejects unsupported x402 versions", () => {
    const challenge = { ...makeChallenge(makeRequirement()), x402Version: 1 };
    expect(() => parsePaymentRequired(challenge)).toThrowError(
      expect.objectContaining({ code: "unsupported_x402_version" }),
    );
  });

  it("rejects a leading-zero or zero amount", () => {
    const requirement = makeRequirement("01");
    expect(() => parsePaymentRequired(makeChallenge(requirement))).toThrowError(
      expect.objectContaining({ code: "invalid_challenge" }),
    );
    const zero = makeRequirement("0");
    expect(() => parsePaymentRequired(makeChallenge(zero))).toThrowError(
      expect.objectContaining({ code: "invalid_challenge" }),
    );
  });

  it("rejects an invalid resource URL", () => {
    const challenge = makeChallenge(makeRequirement());
    challenge.resource = { url: "ftp://example.com/file" };
    expect(() => parsePaymentRequired(challenge)).toThrowError(
      expect.objectContaining({ code: "invalid_challenge" }),
    );
  });

  it("keeps unsupported alternatives in the challenge without invalidating Kite options", () => {
    const kite = makeRequirement();
    const unsupported = makeRequirement("1000000", {
      network: "eip155:8453",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: "0x1111111111111111111111111111111111111111",
      extra: { name: "USD Coin", version: "2" },
    });
    const challenge: PaymentRequired = {
      x402Version: 2,
      accepts: [unsupported, kite],
      resource: { url: "https://api.example.com/v1/weather" },
    };
    const parsed = parsePaymentRequired(challenge);
    expect(parsed.accepts).toHaveLength(2);
    const summary = summarizeChallenge(parsed);
    expect(summary.options[0]?.supportedKiteAsset).toBe(false);
    expect(summary.options[1]?.supportedKiteAsset).toBe(true);
    expect(summary.options[1]?.amountDecimal).toBe("0.001");
  });

  it("compares authorization-relevant fields while ignoring optional presentation extras", () => {
    const a = makeRequirement();
    const b: typeof a = {
      ...a,
      extra: { ...a.extra, merchantName: "Example" },
    };
    expect(sameRequirement(a, b)).toBe(true);
    expect(
      acceptedMatchesRequirement(JSON.parse(JSON.stringify(a)) as unknown, b),
    ).toBe(true);
    expect(sameRequirement(a, { ...b, amount: "2" })).toBe(false);
  });

  it("exposes the expected error class for protocol failures", () => {
    expect(() => parsePaymentRequired({})).toThrow(ChallengeError);
  });

  it("summarizes Kite testnet settlement token metadata", () => {
    const summary = summarizeChallenge(
      parsePaymentRequired(makeChallenge(makeRequirement("2500000000000000000"))),
    );
    expect(summary.options[0]).toMatchObject({
      network: TESTNET.network,
      chainName: TESTNET.name,
      symbol: TESTNET.symbol,
      eip712Name: TESTNET.eip712Name,
      eip712Version: TESTNET.eip712Version,
      amountDecimal: "2.5",
      supportedKiteAsset: true,
    });
  });
});
