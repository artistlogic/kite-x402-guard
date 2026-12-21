import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { makeFixture } from "./helpers.js";

const temporaryDirectories: string[] = [];

async function tempDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "kite-x402-guard-cli-"));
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

function captureIo(): {
  io: { stdout: (text: string) => void; stderr: (text: string) => void };
  stdout: () => string;
  stderr: () => string;
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

describe("command line interface", () => {
  it("prints help and version", async () => {
    const help = captureIo();
    expect(await runCli(["--help"], help.io)).toBe(0);
    expect(help.stdout()).toContain("Payer-side preflight");
    expect(help.stderr()).toBe("");

    const version = captureIo();
    expect(await runCli(["--version"], version.io)).toBe(0);
    expect(version.stdout().trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("inspects, checks, reserves, reports, and releases a fixture through files", async () => {
    const fixture = await makeFixture({ nowMs: Date.now() });
    const directory = await tempDirectory();
    const challengeFile = path.join(directory, "challenge.json");
    const policyFile = path.join(directory, "policy.json");
    const paymentFile = path.join(directory, "payment.json");
    const ledgerFile = path.join(directory, "ledger.jsonl");
    await Promise.all([
      fs.writeFile(challengeFile, JSON.stringify(fixture.challenge), "utf8"),
      fs.writeFile(policyFile, JSON.stringify(fixture.policyInput), "utf8"),
      fs.writeFile(paymentFile, JSON.stringify(fixture.payment), "utf8"),
    ]);

    const inspect = captureIo();
    expect(
      await runCli(["inspect", "--challenge", challengeFile, "--json"], inspect.io),
    ).toBe(0);
    const inspectReport = JSON.parse(inspect.stdout()) as {
      optionCount: number;
      options: Array<{ supportedKiteAsset: boolean }>;
    };
    expect(inspectReport.optionCount).toBe(1);
    expect(inspectReport.options[0]?.supportedKiteAsset).toBe(true);

    const check = captureIo();
    expect(
      await runCli(
        [
          "check",
          "--challenge",
          challengeFile,
          "--policy",
          policyFile,
          "--payment",
          paymentFile,
          "--ledger",
          ledgerFile,
          "--json",
        ],
        check.io,
      ),
    ).toBe(0);
    const checkReport = JSON.parse(check.stdout()) as {
      ok: boolean;
      reason: string;
      selectedIndex: number;
    };
    expect(checkReport).toMatchObject({ ok: true, reason: "ok", selectedIndex: 0 });

    const reserve = captureIo();
    expect(
      await runCli(
        [
          "reserve",
          "--challenge",
          challengeFile,
          "--policy",
          policyFile,
          "--payment",
          paymentFile,
          "--ledger",
          ledgerFile,
          "--json",
        ],
        reserve.io,
      ),
    ).toBe(0);
    const reserveReport = JSON.parse(reserve.stdout()) as {
      ok: boolean;
      ledger: { written: boolean; reservationId: string };
    };
    expect(reserveReport.ok).toBe(true);
    expect(reserveReport.ledger.written).toBe(true);

    const report = captureIo();
    expect(
      await runCli(
        ["report", "--ledger", ledgerFile, "--policy", policyFile, "--json"],
        report.io,
      ),
    ).toBe(0);
    const ledgerReport = JSON.parse(report.stdout()) as {
      counts: { reserved: number; committed: number; released: number };
    };
    expect(ledgerReport.counts).toEqual({ reserved: 1, committed: 0, released: 0 });

    const release = captureIo();
    expect(
      await runCli(
        [
          "release",
          "--ledger",
          ledgerFile,
          "--id",
          reserveReport.ledger.reservationId,
          "--reason",
          "CLI test cancellation",
          "--json",
        ],
        release.io,
      ),
    ).toBe(0);
    const releaseReport = JSON.parse(release.stdout()) as { ok: boolean };
    expect(releaseReport.ok).toBe(true);

    const afterRelease = captureIo();
    expect(
      await runCli(
        ["report", "--ledger", ledgerFile, "--policy", policyFile, "--json"],
        afterRelease.io,
      ),
    ).toBe(0);
    expect(
      (JSON.parse(afterRelease.stdout()) as {
        counts: { reserved: number; committed: number; released: number };
      }).counts,
    ).toEqual({ reserved: 0, committed: 0, released: 1 });
  });

  it("returns a denial report for an invalid challenge", async () => {
    const directory = await tempDirectory();
    const challengeFile = path.join(directory, "challenge.json");
    const policyFile = path.join(directory, "policy.json");
    const fixture = await makeFixture();
    await fs.writeFile(challengeFile, "{}", "utf8");
    await fs.writeFile(policyFile, JSON.stringify(fixture.policyInput), "utf8");

    const capture = captureIo();
    expect(
      await runCli(
        ["check", "--challenge", challengeFile, "--policy", policyFile, "--json"],
        capture.io,
      ),
    ).toBe(1);
    const report = JSON.parse(capture.stdout()) as {
      ok: boolean;
      reason: string;
      paymentSent: boolean;
    };
    expect(report).toMatchObject({
      ok: false,
      reason: "unsupported_x402_version",
      paymentSent: false,
    });
  });

  it("requires a ledger when a policy contains budgets", async () => {
    const fixture = await makeFixture();
    const directory = await tempDirectory();
    const challengeFile = path.join(directory, "challenge.json");
    const policyFile = path.join(directory, "policy.json");
    await fs.writeFile(challengeFile, JSON.stringify(fixture.challenge), "utf8");
    await fs.writeFile(policyFile, JSON.stringify(fixture.policyInput), "utf8");

    const capture = captureIo();
    expect(
      await runCli(["check", "--challenge", challengeFile, "--policy", policyFile], capture.io),
    ).toBe(2);
    expect(capture.stderr()).toContain("missing_ledger");
  });

  it("returns exit 2 for unknown commands and invalid usage", async () => {
    const unknown = captureIo();
    expect(await runCli(["does-not-exist"], unknown.io)).toBe(2);
    expect(unknown.stderr()).toContain("unknown_command");

    const invalid = captureIo();
    expect(await runCli(["check", "--nope"], invalid.io)).toBe(2);
    expect(invalid.stderr()).toContain("invalid_usage");
  });
});
