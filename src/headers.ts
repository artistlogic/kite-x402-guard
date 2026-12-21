import { GuardError } from "./errors.js";
import {
  isRecord,
  MAX_HEADER_CHARS,
  MAX_JSON_BYTES,
} from "./validation.js";

export type ProtocolErrorFactory = (code: string, message: string) => Error;

export const defaultProtocolError: ProtocolErrorFactory = (code, message) =>
  new GuardError(code, message);

export function encodeBase64JsonHeader(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

/**
 * Decode an x402 base64 JSON header.
 *
 * The length check happens before Buffer.from, and re-encoding must produce the
 * exact input. That rejects whitespace, URL-safe base64, and permissive
 * Buffer aliases that could make two different strings decode to one payment
 * object.
 */
export function decodeBase64JsonHeader(
  value: string,
  label: string,
  makeError: ProtocolErrorFactory = defaultProtocolError,
): unknown {
  if (typeof value !== "string" || value.length === 0) {
    throw makeError("invalid_header", `${label} is empty.`);
  }
  if (
    value.length > MAX_HEADER_CHARS ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw makeError(
      "invalid_header",
      `${label} must be canonical base64 of at most ${MAX_HEADER_CHARS} characters.`,
    );
  }

  let bytes: Buffer;
  try {
    bytes = Buffer.from(value, "base64");
  } catch {
    throw makeError("invalid_header", `${label} is not valid base64.`);
  }
  if (bytes.toString("base64") !== value) {
    throw makeError("invalid_header", `${label} is not canonical base64.`);
  }
  if (bytes.length > MAX_JSON_BYTES) {
    throw makeError("invalid_header", `${label} decodes to more than 1 MiB.`);
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw makeError("invalid_header", `${label} is not valid UTF-8.`);
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw makeError("invalid_header", `${label} does not contain valid JSON.`);
  }
}

/**
 * Headers may be represented as a JSON object or as an array of [name, value]
 * pairs. Names are matched case-insensitively because HTTP header names are.
 */
export function findHeader(headers: unknown, name: string): string | undefined {
  const wanted = name.toLowerCase();
  if (isRecord(headers)) {
    for (const [headerName, value] of Object.entries(headers)) {
      if (headerName.toLowerCase() === wanted && typeof value === "string") {
        return value;
      }
    }
  } else if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        entry[0].toLowerCase() === wanted
      ) {
        return entry[1];
      }
    }
  }
  return undefined;
}

export interface CaptureDecodeOptions {
  headerName: string;
  label: string;
  makeError: ProtocolErrorFactory;
  /** Require a captured HTTP status, for example 402 for a challenge. */
  expectedStatus?: number;
}

/**
 * Read a saved fixture in one of three forms:
 *   1. a decoded JSON protocol object;
 *   2. `{ "status": 402, "headers": { "PAYMENT-REQUIRED": "<base64>" } }`;
 *   3. the raw base64 header value.
 */
export function decodeHeaderCapture(
  text: string,
  options: CaptureDecodeOptions,
): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw options.makeError("invalid_input", `${options.label} is empty.`);
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      throw options.makeError(
        "invalid_json",
        `${options.label} starts with JSON but is not valid JSON.`,
      );
    }

    if (isRecord(parsed) && "headers" in parsed) {
      if (options.expectedStatus !== undefined) {
        if (parsed.status !== options.expectedStatus) {
          throw options.makeError(
            "unexpected_status",
            `${options.label} captured HTTP status ${String(parsed.status)}, expected ${options.expectedStatus}.`,
          );
        }
      }
      const header = findHeader(parsed.headers, options.headerName);
      if (!header) {
        throw options.makeError(
          "missing_header",
          `${options.label} has no ${options.headerName} header.`,
        );
      }
      return decodeBase64JsonHeader(
        header,
        `${options.label} ${options.headerName}`,
        options.makeError,
      );
    }

    return parsed;
  }

  return decodeBase64JsonHeader(trimmed, options.label, options.makeError);
}
