import { describe, expect, it } from "vitest";
import {
  KITE_NETWORKS,
  explorerTransactionUrl,
  formatAtomicAmount,
  policyAssetKey,
  resolveKiteNetwork,
} from "../src/networks.js";

describe("Kite network constants", () => {
  it("pins Kite mainnet and testnet values", () => {
    expect(KITE_NETWORKS.mainnet.network).toBe("eip155:2366");
    expect(KITE_NETWORKS.mainnet.chainId).toBe(2366);
    expect(KITE_NETWORKS.mainnet.symbol).toBe("USDC.e");
    expect(KITE_NETWORKS.mainnet.decimals).toBe(6);
    expect(KITE_NETWORKS.mainnet.eip712Name).toBe("Bridged USDC (Kite AI)");
    expect(KITE_NETWORKS.mainnet.eip712Version).toBe("2");

    expect(KITE_NETWORKS.testnet.network).toBe("eip155:2368");
    expect(KITE_NETWORKS.testnet.chainId).toBe(2368);
    expect(KITE_NETWORKS.testnet.symbol).toBe("pieUSD");
    expect(KITE_NETWORKS.testnet.decimals).toBe(18);
    expect(KITE_NETWORKS.testnet.eip712Name).toBe("pieUSD");
    expect(KITE_NETWORKS.testnet.eip712Version).toBe("1");
  });

  it("resolves symbolic, numeric, hex, and CAIP-2 identifiers", () => {
    expect(resolveKiteNetwork("testnet")?.chainId).toBe(2368);
    expect(resolveKiteNetwork("MAINNET")?.chainId).toBe(2366);
    expect(resolveKiteNetwork(2368)?.key).toBe("testnet");
    expect(resolveKiteNetwork("2366")?.key).toBe("mainnet");
    expect(resolveKiteNetwork("0x93e")?.key).toBe("mainnet");
    expect(resolveKiteNetwork("eip155:2368")?.key).toBe("testnet");
    expect(resolveKiteNetwork("eip155:8453")).toBeUndefined();
    expect(resolveKiteNetwork("")).toBeUndefined();
  });

  it("formats atomic amounts without floating point", () => {
    expect(formatAtomicAmount("1000000000000000", 18)).toBe("0.001");
    expect(formatAtomicAmount("1", 18)).toBe("0.000000000000000001");
    expect(formatAtomicAmount("1000000", 6)).toBe("1");
    expect(formatAtomicAmount("0", 18)).toBe("0");
    expect(formatAtomicAmount("123", 0)).toBe("123");
  });

  it("builds canonical policy asset keys and explorer links", () => {
    expect(policyAssetKey("eip155:2368", "0xABC")).toBe("eip155:2368:0xabc");
    expect(
      explorerTransactionUrl(
        KITE_NETWORKS.testnet,
        "0x1111111111111111111111111111111111111111111111111111111111111111",
      ),
    ).toBe(
      "https://testnet.kitescan.ai/tx/0x1111111111111111111111111111111111111111111111111111111111111111",
    );
  });
});
