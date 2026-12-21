import { promises as fs } from "node:fs";
import path from "node:path";
import { LedgerError } from "./errors.js";
import { resolveKiteNetwork } from "./networks.js";
import type { BudgetWindow } from "./policy.js";
import {
  isBytes32Hex,
  isCanonicalUint256Decimal,
  isPositiveUint256Decimal,
  isRecord,
  isSignatureHex,
  normalizeAddress,
} from "./validation.js";

export interface ReserveLedgerEvent {
  version: 1;
  type: "reserve";
  id: string;
  at: number;
  key: string;
  network: string;
  asset: string;
  payer: string;
  payTo: string;
  amount: string;
  nonce: string;
  validAfter: string;
  validBefore: string;
  signature: string;
  digest: string;
}

export interface CommitLedgerEvent {
  version: 1;
  type: "commit";
  id: string;
  at: number;
  reservationId: string;
  txHash: string;
  blockNumber: number;
  confirmations: number;
}

export interface ReleaseLedgerEvent {
  version: 1;
  type: "release";
  id: string;
  at: number;
  reservationId: string;
  reason: string;
}

export type LedgerEvent = ReserveLedgerEvent | CommitLedgerEvent | ReleaseLedgerEvent;
export type ReservationStatus = "reserved" | "committed" | "released";

export interface LedgerReservation {
  id: string;
  key: string;
  at: number;
  network: string;
  asset: string;
  payer: string;
  payTo: string;
  amount: string;
  nonce: string;
  validAfter: string;
  validBefore: string;
  signature: string;
  digest: string;
  status: ReservationStatus;
  committedAt?: number;
  txHash?: string;
  blockNumber?: number;
  confirmations?: number;
  releasedAt?: number;
  releaseReason?: string;
}

export interface LedgerSnapshot {
  events: LedgerEvent[];
  reservations: LedgerReservation[];
  byId: Map<string, LedgerReservation>;
  byKey: Map<string, LedgerReservation>;
}

export interface LedgerStoreOptions {
  now?: () => number;
  lockTimeoutMs?: number;
  staleLockMs?: number;
  maxLedgerBytes?: number;
}

export const MAX_LEDGER_BYTES = 64 * 1024 * 1024;

export function authorizationKey(
  network: string,
  asset: string,
  payer: string,
  nonce: string,
): string {
  return [
    network.toLowerCase(),
    asset.toLowerCase(),
    payer.toLowerCase(),
    nonce.toLowerCase(),
  ].join("|");
}

export function buildLedgerSnapshot(events: readonly LedgerEvent[]): LedgerSnapshot {
  const reservations: LedgerReservation[] = [];
  const byId = new Map<string, LedgerReservation>();
  const byKey = new Map<string, LedgerReservation>();
  const eventIds = new Set<string>();

  for (const event of events) {
    if (eventIds.has(event.id)) {
      throw new LedgerError("invalid_ledger", `Duplicate ledger event id ${event.id}.`);
    }
    eventIds.add(event.id);

    if (event.type === "reserve") {
      if (byId.has(event.id)) {
        throw new LedgerError("invalid_ledger", `Duplicate ledger reservation id ${event.id}.`);
      }
      if (byKey.has(event.key)) {
        throw new LedgerError(
          "invalid_ledger",
          `Duplicate authorization key ${event.key} in ledger.`,
        );
      }
      const reservation: LedgerReservation = {
        id: event.id,
        key: event.key,
        at: event.at,
        network: event.network,
        asset: event.asset,
        payer: event.payer,
        payTo: event.payTo,
        amount: event.amount,
        nonce: event.nonce,
        validAfter: event.validAfter,
        validBefore: event.validBefore,
        signature: event.signature,
        digest: event.digest,
        status: "reserved",
      };
      reservations.push(reservation);
      byId.set(reservation.id, reservation);
      byKey.set(reservation.key, reservation);
      continue;
    }

    const reservation = byId.get(event.reservationId);
    if (!reservation) {
      throw new LedgerError(
        "invalid_ledger",
        `Ledger ${event.type} event references unknown reservation ${event.reservationId}.`,
      );
    }
    if (reservation.status !== "reserved") {
      throw new LedgerError(
        "invalid_ledger",
        `Ledger reservation ${event.reservationId} is already ${reservation.status}.`,
      );
    }

    if (event.type === "commit") {
      reservation.status = "committed";
      reservation.committedAt = event.at;
      reservation.txHash = event.txHash;
      reservation.blockNumber = event.blockNumber;
      reservation.confirmations = event.confirmations;
    } else {
      reservation.status = "released";
      reservation.releasedAt = event.at;
      reservation.releaseReason = event.reason;
    }
  }

  return {
    events: [...events],
    reservations,
    byId,
    byKey,
  };
}

/**
 * Append-only JSONL ledger with an exclusive directory lock and fsync on every
 * append. The ledger is a local operator control, not a shared consensus
 * system; it protects one host from double-reserving the same authorization
 * and from exceeding its own configured budgets.
 */
export class LedgerStore {
  readonly filePath: string;
  private readonly lockPath: string;
  private readonly now: () => number;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
  private readonly maxLedgerBytes: number;

  constructor(filePath: string, options: LedgerStoreOptions = {}) {
    this.filePath = path.resolve(filePath);
    this.lockPath = `${this.filePath}.lock`;
    this.now = options.now ?? (() => Date.now());
    this.lockTimeoutMs = options.lockTimeoutMs ?? 5_000;
    this.staleLockMs = options.staleLockMs ?? 60_000;
    this.maxLedgerBytes = options.maxLedgerBytes ?? MAX_LEDGER_BYTES;
  }

  async readSnapshot(): Promise<LedgerSnapshot> {
    return buildLedgerSnapshot(await this.readEvents());
  }

  /**
   * Run a read-modify-append operation under the host lock. The callback must
   * append only through the provided function; a callback failure leaves any
   * already-appended event in place, so callers should append at most once at
   * the very end of the callback.
   */
  async mutate<T>(
    callback: (
      snapshot: LedgerSnapshot,
      append: (event: LedgerEvent) => Promise<void>,
    ) => Promise<T> | T,
  ): Promise<T> {
    const release = await this.acquireLock();
    try {
      const snapshot = await this.readSnapshot();
      const result = await callback(snapshot, (event) => this.appendEvent(event));
      return result;
    } finally {
      await release();
    }
  }

  private async readEvents(): Promise<LedgerEvent[]> {
    let stat;
    try {
      stat = await fs.stat(this.filePath);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return [];
      }
      throw new LedgerError(
        "ledger_unreadable",
        `Cannot read ledger ${this.filePath}: ${(error as Error).message}`,
      );
    }
    if (stat.size > this.maxLedgerBytes) {
      throw new LedgerError(
        "ledger_too_large",
        `Ledger ${this.filePath} is larger than ${this.maxLedgerBytes} bytes.`,
      );
    }

    let bytes: Buffer;
    try {
      bytes = await fs.readFile(this.filePath);
    } catch (error) {
      throw new LedgerError(
        "ledger_unreadable",
        `Cannot read ledger ${this.filePath}: ${(error as Error).message}`,
      );
    }

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new LedgerError("invalid_ledger", `Ledger ${this.filePath} is not valid UTF-8.`);
    }

    const events: LedgerEvent[] = [];
    const lines = text.split(/\r?\n/);
    for (const [lineIndex, line] of lines.entries()) {
      if (line.trim().length === 0) {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line) as unknown;
      } catch {
        throw new LedgerError(
          "invalid_ledger",
          `Ledger ${this.filePath} line ${lineIndex + 1} is not valid JSON.`,
        );
      }
      events.push(parseLedgerEvent(parsed, lineIndex + 1));
    }
    return events;
  }

  private async appendEvent(event: LedgerEvent): Promise<void> {
    // Validate the serialized event through the same reader used for the file.
    parseLedgerEvent(JSON.parse(JSON.stringify(event)) as unknown, 0);

    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    } catch (error) {
      throw new LedgerError(
        "ledger_unwritable",
        `Cannot create ledger directory for ${this.filePath}: ${(error as Error).message}`,
      );
    }

    let handle;
    try {
      handle = await fs.open(this.filePath, "a", 0o600);
      await handle.writeFile(`${JSON.stringify(event)}\n`, "utf8");
      await handle.sync();
    } catch (error) {
      throw new LedgerError(
        "ledger_unwritable",
        `Cannot append to ledger ${this.filePath}: ${(error as Error).message}`,
      );
    } finally {
      await handle?.close();
    }
  }

  private async acquireLock(): Promise<() => Promise<void>> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true }).catch((error: unknown) => {
      throw new LedgerError(
        "ledger_unwritable",
        `Cannot create ledger directory for ${this.filePath}: ${(error as Error).message}`,
      );
    });

    const started = this.now();
    for (;;) {
      try {
        await fs.mkdir(this.lockPath, { mode: 0o700 });
        await fs.writeFile(
          path.join(this.lockPath, "owner.json"),
          `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`,
          { encoding: "utf8", mode: 0o600 },
        );
        return async () => {
          await fs.rm(this.lockPath, { recursive: true, force: true }).catch(() => {});
        };
      } catch (error) {
        if (!isNodeError(error) || error.code !== "EEXIST") {
          throw new LedgerError(
            "ledger_lock_failed",
            `Cannot lock ledger ${this.filePath}: ${(error as Error).message}`,
          );
        }
        const info = await fs.stat(this.lockPath).catch(() => undefined);
        if (info && this.now() - info.mtimeMs > this.staleLockMs) {
          await fs.rm(this.lockPath, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        if (this.now() - started > this.lockTimeoutMs) {
          throw new LedgerError(
            "ledger_locked",
            `Ledger ${this.filePath} is locked by another operation.`,
          );
        }
        await delay(25);
      }
    }
  }
}

export function windowStart(window: BudgetWindow, nowMs: number): number {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  return window === "day"
    ? Date.UTC(year, month, day)
    : Date.UTC(year, month, 1);
}

export function spendInWindow(
  snapshot: LedgerSnapshot,
  network: string,
  asset: string,
  window: BudgetWindow,
  nowMs: number,
): bigint {
  const start = windowStart(window, nowMs);
  let total = 0n;
  for (const reservation of snapshot.reservations) {
    if (
      reservation.status !== "released" &&
      reservation.network === network &&
      reservation.asset.toLowerCase() === asset.toLowerCase() &&
      reservation.at >= start &&
      reservation.at <= nowMs
    ) {
      total += BigInt(reservation.amount);
    }
  }
  return total;
}

function parseLedgerEvent(raw: unknown, line: number): LedgerEvent {
  const fail = (message: string): never => {
    throw new LedgerError("invalid_ledger", `Ledger line ${line}: ${message}`);
  };
  if (!isRecord(raw)) {
    return fail("event must be an object.");
  }
  if (raw.version !== 1) {
    return fail("event.version must be 1.");
  }
  if (typeof raw.id !== "string" || raw.id.length === 0 || raw.id.length > 128) {
    return fail("event.id must be a non-empty string of at most 128 characters.");
  }
  if (
    typeof raw.at !== "number" ||
    !Number.isSafeInteger(raw.at) ||
    raw.at < 0
  ) {
    return fail("event.at must be a non-negative safe integer millisecond timestamp.");
  }

  if (raw.type === "reserve") {
    if (typeof raw.key !== "string" || raw.key.length > 512) {
      return fail("reserve.key is missing or too long.");
    }
    const network = resolveKiteNetwork(typeof raw.network === "string" ? raw.network : "");
    if (!network || raw.network !== network.network) {
      return fail("reserve.network must be a canonical Kite CAIP-2 network.");
    }
    if (typeof raw.asset !== "string" || raw.asset.toLowerCase() !== network.assetLower) {
      return fail("reserve.asset must be the canonical Kite stablecoin for the network.");
    }
    const payer = normalizeAddress(raw.payer);
    const payTo = normalizeAddress(raw.payTo);
    if (!payer || !payTo) {
      return fail("reserve payer/payTo must be nonzero EVM addresses.");
    }
    if (!isPositiveUint256Decimal(raw.amount)) {
      return fail("reserve.amount must be a positive uint256 decimal string.");
    }
    if (!isBytes32Hex(raw.nonce)) {
      return fail("reserve.nonce must be a 32-byte hex string.");
    }
    if (
      !isCanonicalUint256Decimal(raw.validAfter) ||
      !isCanonicalUint256Decimal(raw.validBefore)
    ) {
      return fail("reserve validity bounds must be uint256 decimal strings.");
    }
    if (!isSignatureHex(raw.signature)) {
      return fail("reserve.signature must be a 65-byte signature.");
    }
    if (!isBytes32Hex(raw.digest)) {
      return fail("reserve.digest must be a 32-byte EIP-712 digest.");
    }
    const expectedKey = authorizationKey(network.network, network.asset, payer, raw.nonce);
    if (raw.key !== expectedKey) {
      return fail("reserve.key does not match the authorization identity.");
    }
    return {
      version: 1,
      type: "reserve",
      id: raw.id,
      at: raw.at,
      key: raw.key,
      network: network.network,
      asset: network.asset,
      payer,
      payTo,
      amount: raw.amount,
      nonce: raw.nonce,
      validAfter: raw.validAfter,
      validBefore: raw.validBefore,
      signature: raw.signature,
      digest: raw.digest,
    };
  }

  if (typeof raw.reservationId !== "string" || raw.reservationId.length === 0) {
    return fail(`${String(raw.type)}.reservationId must be a non-empty string.`);
  }

  if (raw.type === "commit") {
    if (typeof raw.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(raw.txHash)) {
      return fail("commit.txHash must be a 32-byte transaction hash.");
    }
    if (
      typeof raw.blockNumber !== "number" ||
      !Number.isSafeInteger(raw.blockNumber) ||
      raw.blockNumber < 0
    ) {
      return fail("commit.blockNumber must be a non-negative safe integer.");
    }
    if (
      typeof raw.confirmations !== "number" ||
      !Number.isSafeInteger(raw.confirmations) ||
      raw.confirmations < 1
    ) {
      return fail("commit.confirmations must be a positive safe integer.");
    }
    return {
      version: 1,
      type: "commit",
      id: raw.id,
      at: raw.at,
      reservationId: raw.reservationId,
      txHash: raw.txHash,
      blockNumber: raw.blockNumber,
      confirmations: raw.confirmations,
    };
  }

  if (raw.type === "release") {
    if (typeof raw.reason !== "string" || raw.reason.trim().length === 0 || raw.reason.length > 500) {
      return fail("release.reason must be a non-empty string of at most 500 characters.");
    }
    return {
      version: 1,
      type: "release",
      id: raw.id,
      at: raw.at,
      reservationId: raw.reservationId,
      reason: raw.reason,
    };
  }

  return fail(`unknown event type ${String(raw.type)}.`);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
