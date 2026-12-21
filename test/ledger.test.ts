import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LedgerError } from "../src/errors.js";
import {
  LedgerStore,
  authorizationKey,
  buildLedgerSnapshot,
  spendInWindow,
  windowStart,
  type ReserveLedgerEvent,
} from "../src/ledger.js";
import {
  FIXED_NOW_MS,
  TESTNET,
  makeFixture,
  randomHex,
} from "./helpers.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "kite-x402-guard-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function reserveEvent(
  fixture: Awaited<ReturnType<typeof makeFixture>>,
  overrides: Partial<ReserveLedgerEvent> = {},
): Promise<ReserveLedgerEvent> {
  const authorization = fixture.payment.payload.authorization;
  const nonce = overrides.nonce ?? authorization.nonce;
  const at = overrides.at ?? fixture.nowMs;
  return {
    version: 1,
    type: "reserve",
    id: overrides.id ?? `reservation-${nonce.slice(-8)}`,
    at,
    key: authorizationKey(TESTNET.network, TESTNET.asset, authorization.from, nonce),
    network: TESTNET.network,
    asset: TESTNET.asset,
    payer: authorization.from,
    payTo: authorization.to,
    amount: fixture.requirement.amount,
    nonce,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
    signature: `0x${"11".repeat(65)}`,
    digest: `0x${"22".repeat(32)}`,
    ...overrides,
  };
}

describe("append-only spend ledger", () => {
  it("keeps reservations pending until a commit or release event", async () => {
    const fixture = await makeFixture();
    const reserve = await reserveEvent(fixture);
    const snapshot = buildLedgerSnapshot([reserve]);
    expect(snapshot.reservations[0]?.status).toBe("reserved");
    expect(snapshot.byKey.get(reserve.key)?.id).toBe(reserve.id);
    expect(snapshot.byId.get(reserve.id)?.at).toBe(fixture.nowMs);
  });

  it("applies commit and release events only to pending reservations", async () => {
    const fixture = await makeFixture();
    const reserve = await reserveEvent(fixture);
    const committed = buildLedgerSnapshot([
      reserve,
      {
        version: 1,
        type: "commit",
        id: "commit-1",
        at: fixture.nowMs + 1,
        reservationId: reserve.id,
        txHash: randomHex(32),
        blockNumber: 12,
        confirmations: 3,
      },
    ]);
    expect(committed.reservations[0]).toMatchObject({
      status: "committed",
      blockNumber: 12,
      confirmations: 3,
    });

    const released = buildLedgerSnapshot([
      reserve,
      {
        version: 1,
        type: "release",
        id: "release-1",
        at: fixture.nowMs + 2,
        reservationId: reserve.id,
        reason: "merchant never accepted the request",
      },
    ]);
    expect(released.reservations[0]?.status).toBe("released");
    expect(released.reservations[0]?.releaseReason).toContain("never accepted");
  });

  it("rejects a second reservation with the same authorization key", async () => {
    const fixture = await makeFixture();
    const reserve = await reserveEvent(fixture);
    expect(() => buildLedgerSnapshot([reserve, { ...reserve, id: "duplicate" }])).toThrow(
      LedgerError,
    );
  });

  it("rejects transitions for an already-closed reservation", async () => {
    const fixture = await makeFixture();
    const reserve = await reserveEvent(fixture);
    const release = {
      version: 1 as const,
      type: "release" as const,
      id: "release-1",
      at: fixture.nowMs + 1,
      reservationId: reserve.id,
      reason: "cancelled",
    };
    const commit = {
      version: 1 as const,
      type: "commit" as const,
      id: "commit-1",
      at: fixture.nowMs + 2,
      reservationId: reserve.id,
      txHash: randomHex(32),
      blockNumber: 1,
      confirmations: 1,
    };
    expect(() => buildLedgerSnapshot([reserve, release, commit])).toThrow(LedgerError);
  });

  it("counts active reservations in UTC day and month windows but excludes released ones", async () => {
    const fixture = await makeFixture();
    const first = await reserveEvent(fixture, {
      id: "first",
      nonce: randomHex(32),
      at: Date.UTC(2026, 11, 1, 0, 0, 0),
      amount: "1000",
    });
    const second = await reserveEvent(fixture, {
      id: "second",
      nonce: randomHex(32),
      at: Date.UTC(2026, 11, 21, 10, 0, 0),
      amount: "2000",
    });
    const third = await reserveEvent(fixture, {
      id: "third",
      nonce: randomHex(32),
      at: Date.UTC(2026, 11, 21, 11, 0, 0),
      amount: "4000",
    });
    const committedFirst = {
      version: 1 as const,
      type: "commit" as const,
      id: "commit-first",
      at: Date.UTC(2026, 11, 1, 1, 0, 0),
      reservationId: first.id,
      txHash: randomHex(32),
      blockNumber: 1,
      confirmations: 1,
    };
    const releasedThird = {
      version: 1 as const,
      type: "release" as const,
      id: "release-third",
      at: Date.UTC(2026, 11, 21, 12, 0, 0),
      reservationId: third.id,
      reason: "test release",
    };
    const snapshot = buildLedgerSnapshot([
      first,
      second,
      third,
      committedFirst,
      releasedThird,
    ]);
    expect(spendInWindow(snapshot, TESTNET.network, TESTNET.asset, "day", FIXED_NOW_MS)).toBe(
      2000n,
    );
    expect(
      spendInWindow(snapshot, TESTNET.network, TESTNET.asset, "month", FIXED_NOW_MS),
    ).toBe(3000n);
    expect(new Date(windowStart("day", FIXED_NOW_MS)).toISOString()).toBe(
      "2026-12-21T00:00:00.000Z",
    );
    expect(new Date(windowStart("month", FIXED_NOW_MS)).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("persists events through the locked store and reports fsynced reservations", async () => {
    const fixture = await makeFixture();
    const directory = await temporaryDirectory();
    const store = new LedgerStore(path.join(directory, "ledger.jsonl"));
    const event = await reserveEvent(fixture);
    await store.mutate(async (_snapshot, append) => {
      await append(event);
    });
    const snapshot = await store.readSnapshot();
    expect(snapshot.events).toHaveLength(1);
    expect(snapshot.byId.get(event.id)?.status).toBe("reserved");
  });

  it("rejects a malformed ledger instead of silently undercounting spend", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "ledger.jsonl");
    await fs.writeFile(file, "{not-json}\n", "utf8");
    const store = new LedgerStore(file);
    await expect(store.readSnapshot()).rejects.toMatchObject({
      code: "invalid_ledger",
    });
  });

  it("fails closed when the ledger lock cannot be acquired", async () => {
    const fixture = await makeFixture();
    const directory = await temporaryDirectory();
    const file = path.join(directory, "ledger.jsonl");
    const store = new LedgerStore(file, {
      lockTimeoutMs: 50,
      staleLockMs: 60_000,
    });
    await fs.mkdir(`${file}.lock`, { recursive: true });
    const event = await reserveEvent(fixture);
    await expect(
      store.mutate(async (_snapshot, append) => {
        await append(event);
      }),
    ).rejects.toMatchObject({ code: "ledger_locked" });
  });
});
