import { ChallengeError } from "./errors.js";
import { decodeHeaderCapture } from "./headers.js";
import { formatAtomicAmount, resolveKiteNetwork } from "./networks.js";
import {
  isHttpUrl,
  isPositiveUint256Decimal,
  isRecord,
  normalizeAddress,
  sameAddress,
} from "./validation.js";

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
  serviceName?: string;
  tags?: string[];
  iconUrl?: string;
  [key: string]: unknown;
}

export interface PaymentRequirement {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: Record<string, unknown>;
}

export interface PaymentRequired {
  x402Version: 2;
  resource?: ResourceInfo;
  accepts: PaymentRequirement[];
  error?: string;
  extensions?: Record<string, unknown>;
}

export interface ChallengeOptionSummary {
  index: number;
  scheme: string;
  network: string;
  chainName?: string;
  supportedKiteAsset: boolean;
  asset: string;
  symbol?: string;
  amount: string;
  amountDecimal?: string;
  payTo: string;
  maxTimeoutSeconds: number;
  eip712Name?: string;
  eip712Version?: string;
}

export interface ChallengeSummary {
  x402Version: 2;
  resourceUrl?: string;
  optionCount: number;
  options: ChallengeOptionSummary[];
}

/**
 * Parse the shape shared by a 402 challenge and an accepted requirement in a
 * payment payload. Kite-specific network, asset, and EIP-712 checks happen
 * later so one unsupported alternative (for example a Solana option) does not
 * invalidate an otherwise usable EVM challenge.
 */
export function parsePaymentRequirement(raw: unknown, index: number): PaymentRequirement {
  if (!isRecord(raw)) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}] must be an object.`,
    );
  }
  const { scheme, network, asset, amount, payTo, maxTimeoutSeconds } = raw;

  if (typeof scheme !== "string" || !scheme.trim() || Buffer.byteLength(scheme, "utf8") > 64) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].scheme must be a non-empty string of at most 64 bytes.`,
    );
  }
  if (typeof network !== "string" || !network.trim() || Buffer.byteLength(network, "utf8") > 128) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].network must be a non-empty string of at most 128 bytes.`,
    );
  }
  if (typeof asset !== "string" || !asset.trim() || Buffer.byteLength(asset, "utf8") > 256) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].asset must be a non-empty string of at most 256 bytes.`,
    );
  }
  if (typeof payTo !== "string" || !payTo.trim() || Buffer.byteLength(payTo, "utf8") > 256) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].payTo must be a non-empty string of at most 256 bytes.`,
    );
  }
  if (!isPositiveUint256Decimal(amount)) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].amount must be a canonical positive uint256 decimal string.`,
    );
  }
  if (
    typeof maxTimeoutSeconds !== "number" ||
    !Number.isSafeInteger(maxTimeoutSeconds) ||
    maxTimeoutSeconds <= 0
  ) {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].maxTimeoutSeconds must be a positive safe integer.`,
    );
  }

  let extra: Record<string, unknown>;
  if (raw.extra === undefined) {
    extra = {};
  } else if (isRecord(raw.extra)) {
    extra = { ...raw.extra };
  } else {
    throw new ChallengeError(
      "invalid_challenge",
      `accepts[${index}].extra must be an object when present.`,
    );
  }

  return {
    scheme,
    network,
    asset,
    amount,
    payTo,
    maxTimeoutSeconds,
    extra,
  };
}

export function parsePaymentRequired(raw: unknown): PaymentRequired {
  if (!isRecord(raw)) {
    throw new ChallengeError("invalid_challenge", "The 402 challenge must be a JSON object.");
  }
  if (raw.x402Version !== 2) {
    throw new ChallengeError(
      "unsupported_x402_version",
      `Only x402 v2 is supported; received version ${String(raw.x402Version)}.`,
    );
  }
  if (
    !Array.isArray(raw.accepts) ||
    raw.accepts.length === 0 ||
    raw.accepts.length > 100
  ) {
    throw new ChallengeError(
      "invalid_challenge",
      "The 402 challenge must contain 1 to 100 accepts options.",
    );
  }

  const accepts = raw.accepts.map((entry, index) => parsePaymentRequirement(entry, index));

  let resource: ResourceInfo | undefined;
  if (raw.resource !== undefined) {
    if (
      !isRecord(raw.resource) ||
      !isHttpUrl(raw.resource.url) ||
      raw.resource.url.length > 2048
    ) {
      throw new ChallengeError(
        "invalid_challenge",
        "resource.url must be an absolute HTTP(S) URL without credentials or a fragment.",
      );
    }
    resource = { ...raw.resource, url: raw.resource.url };
  }

  if (raw.error !== undefined && typeof raw.error !== "string") {
    throw new ChallengeError("invalid_challenge", "error must be a string when present.");
  }
  if (raw.extensions !== undefined && !isRecord(raw.extensions)) {
    throw new ChallengeError("invalid_challenge", "extensions must be an object when present.");
  }

  return {
    x402Version: 2,
    ...(resource ? { resource } : {}),
    accepts,
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(isRecord(raw.extensions) ? { extensions: raw.extensions } : {}),
  };
}

export function parseChallengeInput(text: string): PaymentRequired {
  const decoded = decodeHeaderCapture(text, {
    headerName: "PAYMENT-REQUIRED",
    label: "challenge",
    expectedStatus: 402,
    makeError: (code, message) => new ChallengeError(code, message),
  });
  return parsePaymentRequired(decoded);
}

/**
 * Compare the fields that define what a payer authorizes. Unknown extra
 * metadata is allowed to differ so wrappers can add presentation hints
 * without forcing the buyer to echo every optional field.
 */
export function sameRequirement(a: PaymentRequirement, b: PaymentRequirement): boolean {
  const aPayTo = normalizeAddress(a.payTo) ?? a.payTo;
  const bPayTo = normalizeAddress(b.payTo) ?? b.payTo;
  const aExtra = isRecord(a.extra) ? a.extra : {};
  const bExtra = isRecord(b.extra) ? b.extra : {};

  return (
    a.scheme === b.scheme &&
    a.network === b.network &&
    a.asset.toLowerCase() === b.asset.toLowerCase() &&
    a.amount === b.amount &&
    sameAddress(aPayTo, bPayTo) &&
    a.maxTimeoutSeconds === b.maxTimeoutSeconds &&
    aExtra.name === bExtra.name &&
    aExtra.version === bExtra.version
  );
}

export function acceptedMatchesRequirement(accepted: unknown, requirement: PaymentRequirement): boolean {
  if (!isRecord(accepted)) {
    return false;
  }
  try {
    const parsed = parsePaymentRequirement(accepted, 0);
    return sameRequirement(parsed, requirement);
  } catch {
    return false;
  }
}

export function summarizeChallenge(challenge: PaymentRequired): ChallengeSummary {
  return {
    x402Version: challenge.x402Version,
    ...(challenge.resource ? { resourceUrl: challenge.resource.url } : {}),
    optionCount: challenge.accepts.length,
    options: challenge.accepts.map((requirement, index) => {
      const chain = resolveKiteNetwork(requirement.network);
      const exactKiteNetwork =
        chain && requirement.network === chain.network ? chain : undefined;
      const assetMatches =
        exactKiteNetwork !== undefined &&
        requirement.asset.toLowerCase() === exactKiteNetwork.assetLower;
      const extra = requirement.extra;

      return {
        index,
        scheme: requirement.scheme,
        network: requirement.network,
        ...(exactKiteNetwork ? { chainName: exactKiteNetwork.name } : {}),
        supportedKiteAsset: assetMatches,
        asset: requirement.asset,
        ...(assetMatches
          ? {
              symbol: exactKiteNetwork.symbol,
              amountDecimal: formatAtomicAmount(
                requirement.amount,
                exactKiteNetwork.decimals,
              ),
            }
          : {}),
        amount: requirement.amount,
        payTo: requirement.payTo,
        maxTimeoutSeconds: requirement.maxTimeoutSeconds,
        ...(typeof extra.name === "string" ? { eip712Name: extra.name } : {}),
        ...(typeof extra.version === "string" ? { eip712Version: extra.version } : {}),
      };
    }),
  };
}
