/**
 * Kite network and x402 settlement-token constants.
 *
 * Values follow the Kite developer documentation and the canonical
 * gokite-ai/kite-x402-services configuration mirrored by the community
 * wrappers. Do not derive these from an untrusted 402 response: a merchant
 * controls the `extra` metadata in its challenge, while these values define
 * the EIP-712 domain the payer is actually signing over.
 */
export type KiteNetworkKey = "mainnet" | "testnet";
export type Caip2Network = `eip155:${number}`;

export interface KiteNetwork {
  readonly key: KiteNetworkKey;
  readonly name: string;
  readonly chainId: number;
  readonly network: Caip2Network;
  readonly asset: string;
  readonly assetLower: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly eip712Name: string;
  readonly eip712Version: string;
  readonly rpcUrl: string;
  readonly explorerUrl: string;
}

export const KITE_NETWORKS: Record<KiteNetworkKey, KiteNetwork> = {
  mainnet: {
    key: "mainnet",
    name: "Kite Mainnet",
    chainId: 2366,
    network: "eip155:2366",
    asset: "0x7aB6f3ed87C42eF0aDb67Ed95090f8bF5240149e",
    assetLower: "0x7ab6f3ed87c42ef0adb67ed95090f8bf5240149e",
    symbol: "USDC.e",
    decimals: 6,
    eip712Name: "Bridged USDC (Kite AI)",
    eip712Version: "2",
    rpcUrl: "https://rpc.gokite.ai/",
    explorerUrl: "https://kitescan.ai",
  },
  testnet: {
    key: "testnet",
    name: "Kite Testnet",
    chainId: 2368,
    network: "eip155:2368",
    asset: "0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A",
    assetLower: "0x38129cf4ce5e183eff248f42a7d345bb1b47621a",
    symbol: "pieUSD",
    decimals: 18,
    eip712Name: "pieUSD",
    eip712Version: "1",
    rpcUrl: "https://rpc-testnet.gokite.ai/",
    explorerUrl: "https://testnet.kitescan.ai",
  },
};

export const KITE_NETWORK_LIST: readonly KiteNetwork[] = Object.values(KITE_NETWORKS);

/**
 * Resolve a symbolic name, chain id, hex chain id, or CAIP-2 identifier.
 * Challenge parsing applies an additional strict CAIP-2 check; this helper is
 * intentionally broader for CLI flags and policy diagnostics.
 */
export function resolveKiteNetwork(identifier: string | number): KiteNetwork | undefined {
  const raw = String(identifier).trim().toLowerCase();
  if (!raw) {
    return undefined;
  }
  const numeric = raw.startsWith("0x") ? String(Number.parseInt(raw, 16)) : raw;
  return KITE_NETWORK_LIST.find(
    (network) =>
      raw === network.key ||
      numeric === String(network.chainId) ||
      raw === network.network ||
      raw === `0x${network.chainId.toString(16)}`,
  );
}

export function kiteNetworkByChainId(chainId: number): KiteNetwork | undefined {
  return KITE_NETWORK_LIST.find((network) => network.chainId === chainId);
}

export function policyAssetKey(network: string, asset: string): string {
  return `${network}:${asset.toLowerCase()}`;
}

export function formatAtomicAmount(amount: string, decimals: number): string {
  if (!isCanonicalUintString(amount)) {
    return amount;
  }
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 77) {
    throw new RangeError("Token decimals must be an integer from 0 to 77.");
  }
  if (decimals === 0) {
    return amount;
  }
  const padded = amount.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole;
}

export function explorerTransactionUrl(network: KiteNetwork, txHash: string): string {
  return `${network.explorerUrl}/tx/${txHash}`;
}

function isCanonicalUintString(value: string): boolean {
  return /^(0|[1-9]\d{0,77})$/.test(value);
}
