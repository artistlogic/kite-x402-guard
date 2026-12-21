import { InputError } from "./errors.js";
import {
  policyAssetKey,
  resolveKiteNetwork,
  type Caip2Network,
} from "./networks.js";
import {
  isNonEmptyString,
  isPositiveUint256Decimal,
  isRecord,
  normalizeAddress,
} from "./validation.js";

export type BudgetWindow = "day" | "month";

export interface BudgetPolicy {
  id: string;
  window: BudgetWindow;
  limit: string;
}

export interface AssetLimitPolicy {
  key: string;
  network: Caip2Network;
  asset: string;
  maxPerPayment: string;
  maxChallengeTimeoutSeconds: number;
  maxAuthorizationLifetimeSeconds: number;
  budgets: BudgetPolicy[];
}

export interface GuardPolicy {
  version: 1;
  payer: string;
  allowedPayees: string[];
  allowedResourceHosts: string[];
  clockSkewSeconds: number;
  limits: Record<string, AssetLimitPolicy>;
}

const POLICY_KEYS = ["version", "payer", "allowedPayees", "allowedResourceHosts", "clockSkewSeconds", "limits"];
const LIMIT_KEYS = [
  "maxPerPayment",
  "maxChallengeTimeoutSeconds",
  "maxAuthorizationLifetimeSeconds",
  "budgets",
];
const BUDGET_KEYS = ["id", "window", "limit"];
const BUDGET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function parsePolicy(raw: unknown): GuardPolicy {
  if (!isRecord(raw)) {
    return fail("Policy must be a JSON object.");
  }
  assertOnlyKeys(raw, POLICY_KEYS, "policy");

  if (raw.version !== 1) {
    return fail("policy.version must be 1.");
  }

  const payer = normalizeAddress(raw.payer);
  if (!payer) {
    return fail("policy.payer must be a nonzero EVM address.");
  }

  const allowedPayees = parsePayeeList(raw.allowedPayees);
  const allowedResourceHosts = parseHostList(raw.allowedResourceHosts);
  const clockSkewSeconds = parseOptionalInteger(
    raw.clockSkewSeconds,
    "policy.clockSkewSeconds",
    0,
    300,
    30,
  );

  if (!isRecord(raw.limits) || Object.keys(raw.limits).length === 0) {
    return fail("policy.limits must contain at least one Kite network/asset entry.");
  }
  if (Object.keys(raw.limits).length > 10) {
    return fail("policy.limits may contain at most 10 network/asset entries.");
  }

  const limits: Record<string, AssetLimitPolicy> = {};
  const budgetIds = new Set<string>();

  for (const [rawKey, rawLimit] of Object.entries(raw.limits)) {
    const parsedKey = parseLimitKey(rawKey);
    if (typeof parsedKey === "string") {
      return fail(parsedKey);
    }
    if (Object.prototype.hasOwnProperty.call(limits, parsedKey.key)) {
      return fail(`Duplicate policy limit for ${parsedKey.key}.`);
    }
    if (!isRecord(rawLimit)) {
      return fail(`policy.limits["${rawKey}"] must be an object.`);
    }
    assertOnlyKeys(rawLimit, LIMIT_KEYS, `policy.limits["${rawKey}"]`);

    if (!isPositiveUint256Decimal(rawLimit.maxPerPayment)) {
      return fail(
        `policy.limits["${rawKey}"].maxPerPayment must be a positive uint256 atomic amount.`,
      );
    }
    const maxChallengeTimeoutSeconds = parseOptionalInteger(
      rawLimit.maxChallengeTimeoutSeconds,
      `policy.limits["${rawKey}"].maxChallengeTimeoutSeconds`,
      1,
      86_400,
      300,
    );
    const maxAuthorizationLifetimeSeconds = parseOptionalInteger(
      rawLimit.maxAuthorizationLifetimeSeconds,
      `policy.limits["${rawKey}"].maxAuthorizationLifetimeSeconds`,
      1,
      86_400,
      maxChallengeTimeoutSeconds,
    );
    const budgets = parseBudgets(rawLimit.budgets, rawKey, budgetIds);

    limits[parsedKey.key] = {
      key: parsedKey.key,
      network: parsedKey.network,
      asset: parsedKey.asset,
      maxPerPayment: rawLimit.maxPerPayment,
      maxChallengeTimeoutSeconds,
      maxAuthorizationLifetimeSeconds,
      budgets,
    };
  }

  return {
    version: 1,
    payer,
    allowedPayees,
    allowedResourceHosts,
    clockSkewSeconds,
    limits,
  };
}

export function findAssetPolicy(
  policy: GuardPolicy,
  network: string,
  asset: string,
): AssetLimitPolicy | undefined {
  return policy.limits[policyAssetKey(network, asset)];
}

export function policyHasBudgets(policy: GuardPolicy): boolean {
  return Object.values(policy.limits).some((limit) => limit.budgets.length > 0);
}

export function payeeAllowed(policy: GuardPolicy, payTo: string): boolean {
  const wanted = payTo.toLowerCase();
  return policy.allowedPayees.some((allowed) => allowed.toLowerCase() === wanted);
}

function parsePayeeList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1000) {
    return fail("policy.allowedPayees must contain 1 to 1000 addresses.");
  }
  const seen = new Set<string>();
  const payees: string[] = [];
  for (const [index, entry] of value.entries()) {
    const address = normalizeAddress(entry);
    if (!address) {
      return fail(`policy.allowedPayees[${index}] must be a nonzero EVM address.`);
    }
    const lower = address.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      payees.push(address);
    }
  }
  return payees;
}

function parseHostList(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    return fail("policy.allowedResourceHosts, when present, must contain 1 to 100 hosts.");
  }
  const seen = new Set<string>();
  const hosts: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isNonEmptyString(entry, 253)) {
      return fail(`policy.allowedResourceHosts[${index}] must be a non-empty host name.`);
    }
    const host = entry.toLowerCase();
    if (!isSupportedHostName(host)) {
      return fail(
        `policy.allowedResourceHosts[${index}] must be a host name without scheme, port, path, or wildcard.`,
      );
    }
    if (!seen.has(host)) {
      seen.add(host);
      hosts.push(host);
    }
  }
  return hosts;
}

function parseLimitKey(
  rawKey: string,
): { key: string; network: Caip2Network; asset: string } | string {
  const separator = rawKey.lastIndexOf(":");
  if (separator <= 0 || separator === rawKey.length - 1) {
    return `policy.limits key "${rawKey}" must use "<caip2-network>:<asset>" format.`;
  }
  const rawNetwork = rawKey.slice(0, separator);
  const rawAsset = rawKey.slice(separator + 1);
  const chain = resolveKiteNetwork(rawNetwork);
  if (!chain || rawNetwork !== chain.network) {
    return `policy.limits key "${rawKey}" must name Kite mainnet or testnet by CAIP-2 (eip155:2366 or eip155:2368).`;
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(rawAsset)) {
    return `policy.limits key "${rawKey}" must end in a 20-byte asset address.`;
  }
  if (rawAsset.toLowerCase() !== chain.assetLower) {
    return `policy.limits key "${rawKey}" is not the canonical stablecoin for ${chain.name}.`;
  }
  return {
    key: policyAssetKey(chain.network, chain.asset),
    network: chain.network,
    asset: chain.asset,
  };
}

function parseBudgets(
  rawBudgets: unknown,
  limitLabel: string,
  seenIds: Set<string>,
): BudgetPolicy[] {
  if (rawBudgets === undefined) {
    return [];
  }
  if (!Array.isArray(rawBudgets) || rawBudgets.length > 20) {
    return fail(`policy.limits["${limitLabel}"].budgets must be an array of at most 20 budgets.`);
  }
  const budgets: BudgetPolicy[] = [];
  for (const [index, rawBudget] of rawBudgets.entries()) {
    if (!isRecord(rawBudget)) {
      return fail(`policy.limits["${limitLabel}"].budgets[${index}] must be an object.`);
    }
    assertOnlyKeys(
      rawBudget,
      BUDGET_KEYS,
      `policy.limits["${limitLabel}"].budgets[${index}]`,
    );
    if (typeof rawBudget.id !== "string" || !BUDGET_ID_PATTERN.test(rawBudget.id)) {
      return fail(
        `policy.limits["${limitLabel}"].budgets[${index}].id must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}.`,
      );
    }
    if (seenIds.has(rawBudget.id)) {
      return fail(`Budget id "${rawBudget.id}" is duplicated in policy.limits.`);
    }
    if (rawBudget.window !== "day" && rawBudget.window !== "month") {
      return fail(
        `policy.limits["${limitLabel}"].budgets[${index}].window must be "day" or "month".`,
      );
    }
    if (!isPositiveUint256Decimal(rawBudget.limit)) {
      return fail(
        `policy.limits["${limitLabel}"].budgets[${index}].limit must be a positive uint256 atomic amount.`,
      );
    }
    seenIds.add(rawBudget.id);
    budgets.push({
      id: rawBudget.id,
      window: rawBudget.window,
      limit: rawBudget.limit,
    });
  }
  return budgets;
}

function parseOptionalInteger(
  value: unknown,
  label: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    return fail(`${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function isSupportedHostName(host: string): boolean {
  // Host allowlists deliberately exclude schemes, ports, paths, and wildcards.
  // IPv4 literals and ordinary DNS names (including IDN punycode) are covered.
  return (
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      host,
    ) ||
    /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(
      host,
    )
  );
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(allowed);
  const unknownKeys = Object.keys(value).filter((key) => !allowedSet.has(key));
  if (unknownKeys.length > 0) {
    fail(`${label} has unsupported field(s): ${unknownKeys.join(", ")}.`);
  }
}

function fail(message: string): never {
  throw new InputError("invalid_policy", message);
}
