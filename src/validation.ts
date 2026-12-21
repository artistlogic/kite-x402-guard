import { getAddress } from "ethers";

export const UINT256_MAX = (1n << 256n) - 1n;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const MAX_JSON_BYTES = 1_048_576;
export const MAX_HEADER_CHARS = 65_536;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isHexAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

export function normalizeAddress(value: unknown): string | undefined {
  if (!isHexAddress(value) || value.toLowerCase() === ZERO_ADDRESS) {
    return undefined;
  }
  try {
    return getAddress(value);
  } catch {
    return undefined;
  }
}

export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function isCanonicalUint256Decimal(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,77})$/.test(value)
  ) {
    return false;
  }
  return BigInt(value) <= UINT256_MAX;
}

export function isPositiveUint256Decimal(value: unknown): value is string {
  return isCanonicalUint256Decimal(value) && value !== "0";
}

export function isBytes32Hex(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

export function isSignatureHex(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{130}$/.test(value);
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function isNonEmptyString(value: unknown, maxBytes = 256): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

export function hasControlCharacters(value: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f]/.test(value);
}

export function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(allowed);
  const unknownKeys = Object.keys(value).filter((key) => !allowedSet.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`${label} has unsupported field(s): ${unknownKeys.join(", ")}`);
  }
}
