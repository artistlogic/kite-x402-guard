#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { PaymentRequired } from "./challenge.js";
import { parseChallengeInput } from "./challenge.js";
import {
  ChallengeError,
  GuardError,
  InputError,
  LedgerError,
  PaymentError,
  RpcError,
} from "./errors.js";
import {
  buildLedgerReport,
  checkPayment,
  confirmSettlement,
  inspectChallenge,
  releaseReservation,
  reservePayment,
  type CheckReport,
  type ConfirmReport,
  type LedgerReport,
  type ReleaseReport,
  type ReserveReport,
} from "./guard.js";
import { readJsonFile, readUtf8File } from "./io.js";
import { LedgerStore } from "./ledger.js";
import { resolveKiteNetwork } from "./networks.js";
import {
  parsePaymentInput,
  parseSettlementResponseInput,
  type PaymentPayload,
  type SettlementResponse,
} from "./payment.js";
import { parsePolicy, policyHasBudgets, type GuardPolicy } from "./policy.js";
import { createKiteRpcClient } from "./rpc.js";
import { packageVersion } from "./version.js";

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

type CliValues = Record<string, string | boolean | undefined>;
type CliOptionSpec = Record<string, { type: "string" | "boolean"; short?: string }>;

interface RpcCheckReport {
  ok: boolean;
  scope: "rpc-check";
  reason: string;
  message: string;
  network: string;
  chainName: string;
  rpcUrl: string;
  chainId?: number;
  expectedChainId?: number;
  blockNumber?: number;
  paymentSent: false;
}

const MAIN_HELP = `kite-x402-guard ${packageVersion()}

Payer-side preflight and durable spend ledger for x402 v2 payments on Kite.
This tool never signs, sends, or broadcasts a payment.

USAGE
  kite-x402-guard <command> [options]

COMMANDS
  inspect     Decode a 402 challenge and show its payment options.
  check       Check a challenge (and optionally a signed payment) against policy.
  reserve     Re-run all checks and reserve the authorization in the ledger.
  confirm     Verify a settlement transaction on Kite and commit the reservation.
  release     Release an unsettled reservation.
  report      Summarize reservations and configured budgets.
  rpc-check   Read the chain id and latest block from a Kite RPC endpoint.

GLOBAL OPTIONS
  -h, --help  Show help.
  --version   Show version.

CAPTURE INPUTS
  Challenge files may contain decoded x402 JSON, the raw PAYMENT-REQUIRED base64
  header, or {"status":402,"headers":{"PAYMENT-REQUIRED":"..."}}.
  Payment and settlement files accept the analogous JSON, raw header, or capture.

DOCUMENTATION
  README.md, docs/CLI.md, docs/POLICY.md, docs/ARCHITECTURE.md

EXIT CODES
  0  Check passed or operation completed.
  1  Check blocked, verification failed, or a reservation state prevented the action.
  2  Invalid usage, policy, file, or local ledger input.`;

const COMMAND_HELP: Record<string, string> = {
  inspect: `Usage: kite-x402-guard inspect --challenge <file> [--json]

Decode an x402 v2 PAYMENT-REQUIRED challenge and list every advertised option.
This is informational and does not apply a policy.`,
  check: `Usage: kite-x402-guard check --challenge <file> --policy <file>
       [--payment <file>] [--ledger <file>] [--json]

Validate the challenge, local policy, and optional signed payment. If the policy
contains budgets, --ledger is required so those budgets can be evaluated.
No reservation is written.`,
  reserve: `Usage: kite-x402-guard reserve --challenge <file> --policy <file>
       --payment <file> --ledger <file> [--json]

Validate everything and atomically append a reservation under an exclusive local
lock. Reusing a reserved, settled, or released authorization is rejected.`,
  confirm: `Usage: kite-x402-guard confirm --ledger <file> --id <reservation-id>
       (--tx <hash> | --response <file>)
       [--min-confirmations <n>] [--rpc-url <url>] [--json]

Verify the exact EIP-3009 authorization, token Transfer event, successful receipt,
canonical block, and confirmation depth on Kite. Commits the ledger reservation
only after all checks pass.`,
  release: `Usage: kite-x402-guard release --ledger <file> --id <reservation-id>
       --reason <text> [--json]

Release an unsettled reservation. This does not revoke the signed authorization
or undo an on-chain transfer.`,
  report: `Usage: kite-x402-guard report --ledger <file> [--policy <file>] [--json]

Show counts, totals, reservation details, and (when a policy is supplied) budget
usage for the current UTC day and month.`,
  "rpc-check": `Usage: kite-x402-guard rpc-check --network <mainnet|testnet|caip2|chain-id>
       [--rpc-url <url>] [--json]

Read-only connectivity check: verifies the endpoint's chain id matches the
requested Kite network and prints the latest block number.`,
};

const LEDGER_OPTION = { type: "string" as const };
const JSON_OPTION = { type: "boolean" as const };
const HELP_OPTION = { type: "boolean" as const, short: "h" };
const COMMON_OPTIONS: CliOptionSpec = { help: HELP_OPTION, json: JSON_OPTION };
const INSPECT_OPTIONS: CliOptionSpec = {
  ...COMMON_OPTIONS,
  challenge: { type: "string" },
};
const CHECK_OPTIONS: CliOptionSpec = {
  ...COMMON_OPTIONS,
  challenge: { type: "string" },
  policy: { type: "string" },
  payment: { type: "string" },
  ledger: LEDGER_OPTION,
};
const CONFIRM_OPTIONS: CliOptionSpec = {
  ...COMMON_OPTIONS,
  ledger: LEDGER_OPTION,
  id: { type: "string" },
  tx: { type: "string" },
  response: { type: "string" },
  "min-confirmations": { type: "string" },
  "rpc-url": { type: "string" },
};

export async function runCli(
  argv: string[],
  io: CliIO = {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
): Promise<number> {
  let command: string | undefined;
  try {
    if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
      io.stdout(`${MAIN_HELP}\n`);
      return 0;
    }
    if (argv[0] === "--version" || argv[0] === "-v") {
      io.stdout(`${packageVersion()}\n`);
      return 0;
    }
    command = argv[0];
    const rest = argv.slice(1);

    switch (command) {
      case "inspect":
        return await runInspect(rest, io);
      case "check":
        return await runCheck(rest, io);
      case "reserve":
        return await runReserve(rest, io);
      case "confirm":
        return await runConfirm(rest, io);
      case "release":
        return await runRelease(rest, io);
      case "report":
        return await runReport(rest, io);
      case "rpc-check":
        return await runRpcCheck(rest, io);
      default:
        throw new InputError(
          "unknown_command",
          `Unknown command "${command}". Run kite-x402-guard --help.`,
        );
    }
  } catch (error) {
    if (error instanceof InputError || error instanceof LedgerError) {
      io.stderr(`Error [${error.code}]: ${error.message}\n`);
      return 2;
    }
    if (error instanceof GuardError) {
      io.stderr(`Error [${error.code}]: ${error.message}\n`);
      return 1;
    }
    io.stderr(`Unexpected error: ${(error as Error).message}\n`);
    return 2;
  }
}

async function runInspect(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, INSPECT_OPTIONS);
  if (values.help) {
    return printHelp("inspect", io);
  }
  const challengeFile = requireString(values, "challenge");
  let challenge: PaymentRequired;
  try {
    challenge = await loadChallenge(challengeFile);
  } catch (error) {
    if (error instanceof ChallengeError) {
      output(io, values.json === true, {
        ok: false,
        scope: "challenge-inspection",
        reason: error.code,
        message: error.message,
      });
      return 1;
    }
    throw error;
  }
  const summary = inspectChallenge(challenge);
  if (values.json === true) {
    outputJson(io, summary);
    return 0;
  }
  writeLine(io, `Challenge: x402 v${summary.x402Version}, ${summary.optionCount} option(s)`);
  if (summary.resourceUrl) {
    writeLine(io, `Resource: ${summary.resourceUrl}`);
  }
  for (const option of summary.options) {
    const network = option.chainName ?? option.network;
    const amount = option.amountDecimal
      ? `${option.amountDecimal} ${option.symbol}`
      : `${option.amount} atomic units`;
    writeLine(
      io,
      `  [${option.index}] ${option.scheme} ${network} | ${amount} -> ${option.payTo} | ${option.supportedKiteAsset ? "Kite token" : "not a pinned Kite token"}`,
    );
  }
  return 0;
}

async function runCheck(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, CHECK_OPTIONS);
  if (values.help) {
    return printHelp("check", io);
  }
  const policy = await loadPolicy(requireString(values, "policy"));
  const challengeFile = requireString(values, "challenge");
  const paymentFile = optionalString(values, "payment");
  const ledgerFile = optionalString(values, "ledger");

  let challenge: PaymentRequired;
  try {
    challenge = await loadChallenge(challengeFile);
  } catch (error) {
    if (error instanceof ChallengeError) {
      return printCheckFailure(io, values.json === true, error.code, error.message);
    }
    throw error;
  }

  let payment: PaymentPayload | undefined;
  if (paymentFile) {
    try {
      payment = await loadPayment(paymentFile);
    } catch (error) {
      if (error instanceof PaymentError) {
        return printCheckFailure(io, values.json === true, error.code, error.message);
      }
      throw error;
    }
  }

  if (policyHasBudgets(policy) && !ledgerFile) {
    throw new InputError(
      "missing_ledger",
      "This policy defines budgets; pass --ledger <file> so they can be enforced.",
    );
  }
  const ledger = ledgerFile ? new LedgerStore(ledgerFile) : undefined;
  const report = await checkPayment({
    policy,
    challenge,
    ...(payment ? { payment } : {}),
    ...(ledger ? { ledger } : {}),
  });
  output(io, values.json === true, report);
  return report.ok ? 0 : 1;
}

async function runReserve(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, CHECK_OPTIONS);
  if (values.help) {
    return printHelp("reserve", io);
  }
  const policy = await loadPolicy(requireString(values, "policy"));
  const challengeFile = requireString(values, "challenge");
  const paymentFile = requireString(values, "payment");
  const ledgerFile = requireString(values, "ledger");
  const ledger = new LedgerStore(ledgerFile);

  let challenge: PaymentRequired;
  try {
    challenge = await loadChallenge(challengeFile);
  } catch (error) {
    if (error instanceof ChallengeError) {
      return printCheckFailure(io, values.json === true, error.code, error.message, ledgerFile);
    }
    throw error;
  }
  let payment: PaymentPayload;
  try {
    payment = await loadPayment(paymentFile);
  } catch (error) {
    if (error instanceof PaymentError) {
      return printCheckFailure(io, values.json === true, error.code, error.message, ledgerFile);
    }
    throw error;
  }

  const report = await reservePayment({ policy, challenge, payment, ledger });
  output(io, values.json === true, report);
  return report.ok ? 0 : 1;
}

async function runConfirm(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, CONFIRM_OPTIONS);
  if (values.help) {
    return printHelp("confirm", io);
  }
  const ledger = new LedgerStore(requireString(values, "ledger"));
  const reservationId = requireString(values, "id");
  const tx = optionalString(values, "tx");
  const responseFile = optionalString(values, "response");
  if (!tx && !responseFile) {
    throw new InputError(
      "missing_transaction",
      "confirm requires --tx <hash> or --response <file>.",
    );
  }
  const minConfirmations = parsePositiveInteger(
    optionalString(values, "min-confirmations") ?? "1",
    "min-confirmations",
  );
  const rpcUrl = optionalString(values, "rpc-url");

  let settlementResponse: SettlementResponse | undefined;
  if (responseFile) {
    try {
      const text = await readUtf8File(responseFile, "settlement response");
      settlementResponse = parseSettlementResponseInput(text);
    } catch (error) {
      if (error instanceof PaymentError) {
        const report = confirmFailureReport(reservationId, error.code, error.message, tx);
        output(io, values.json === true, report);
        return 1;
      }
      throw error;
    }
  }

  const report = await confirmSettlement({
    ledger,
    reservationId,
    ...(tx ? { txHash: tx } : {}),
    ...(settlementResponse ? { settlementResponse } : {}),
    ...(rpcUrl ? { rpcUrl } : {}),
    minConfirmations,
  });
  output(io, values.json === true, report);
  return report.ok ? 0 : 1;
}

async function runRelease(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, {
    ...COMMON_OPTIONS,
    ledger: LEDGER_OPTION,
    id: { type: "string" },
    reason: { type: "string" },
  });
  if (values.help) {
    return printHelp("release", io);
  }
  const ledger = new LedgerStore(requireString(values, "ledger"));
  const reservationId = requireString(values, "id");
  const reason = requireString(values, "reason");
  const report = await releaseReservation({ ledger, reservationId, reason });
  output(io, values.json === true, report);
  return report.ok ? 0 : 1;
}

async function runReport(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, {
    ...COMMON_OPTIONS,
    ledger: LEDGER_OPTION,
    policy: { type: "string" },
  });
  if (values.help) {
    return printHelp("report", io);
  }
  const ledger = new LedgerStore(requireString(values, "ledger"));
  const policyFile = optionalString(values, "policy");
  const policy = policyFile ? await loadPolicy(policyFile) : undefined;
  const report = await buildLedgerReport(ledger, policy);
  output(io, values.json === true, report);
  return 0;
}

async function runRpcCheck(args: string[], io: CliIO): Promise<number> {
  const values = parseCommandOptions(args, {
    ...COMMON_OPTIONS,
    network: { type: "string" },
    "rpc-url": { type: "string" },
  });
  if (values.help) {
    return printHelp("rpc-check", io);
  }
  const requested = requireString(values, "network");
  const network = resolveKiteNetwork(requested);
  if (!network) {
    throw new InputError(
      "invalid_network",
      "--network must be mainnet, testnet, a Kite chain id, or eip155:2366 / eip155:2368.",
    );
  }
  const rpcUrl = optionalString(values, "rpc-url") ?? network.rpcUrl;
  const rpc = createKiteRpcClient(rpcUrl);

  try {
    const [chainId, blockNumber] = await Promise.all([
      rpc.getChainId(),
      rpc.getBlockNumber(),
    ]);
    const report = {
      ok: chainId === network.chainId,
      scope: "rpc-check",
      reason: chainId === network.chainId ? "ok" : "chain_id_mismatch",
      message:
        chainId === network.chainId
          ? `Connected to ${network.name}.`
          : `RPC chain id ${chainId} does not match ${network.name} (${network.chainId}).`,
      network: network.network,
      chainName: network.name,
      rpcUrl,
      chainId,
      expectedChainId: network.chainId,
      blockNumber,
      paymentSent: false,
    };
    output(io, values.json === true, report);
    return report.ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof RpcError)) {
      throw error;
    }
    output(
      io,
      values.json === true,
      {
        ok: false,
        scope: "rpc-check",
        reason: error.code,
        message: error.message,
        network: network.network,
        chainName: network.name,
        rpcUrl,
        paymentSent: false,
      },
    );
    return 1;
  }
}

async function loadPolicy(file: string): Promise<GuardPolicy> {
  return parsePolicy(await readJsonFile(file, "policy"));
}

async function loadChallenge(file: string): Promise<PaymentRequired> {
  const text = await readUtf8File(file, "challenge");
  return parseChallengeInput(text);
}

async function loadPayment(file: string): Promise<PaymentPayload> {
  const text = await readUtf8File(file, "payment");
  return parsePaymentInput(text);
}

function parseCommandOptions(args: string[], options: CliOptionSpec): CliValues {
  try {
    const parsed = parseArgs({
      args,
      options,
      strict: true,
      allowPositionals: false,
    });
    return parsed.values as CliValues;
  } catch (error) {
    throw new InputError("invalid_usage", (error as Error).message);
  }
}

function requireString(values: CliValues, key: string): string {
  const value = optionalString(values, key);
  if (!value) {
    throw new InputError("missing_option", `Missing required option --${key}.`);
  }
  return value;
}

function optionalString(values: CliValues, key: string): string | undefined {
  const value = values[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InputError("invalid_option", `Option --${key} requires a non-empty value.`);
  }
  return value;
}

function parsePositiveInteger(value: string, label: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new InputError("invalid_option", `--${label} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new InputError("invalid_option", `--${label} is too large.`);
  }
  return parsed;
}

function printHelp(command: string, io: CliIO): number {
  const text = COMMAND_HELP[command];
  if (!text) {
    throw new InputError("unknown_command", `No help is available for ${command}.`);
  }
  io.stdout(`${text}\n`);
  return 0;
}

function output(io: CliIO, json: boolean, value: unknown): void {
  if (json) {
    outputJson(io, value);
  } else if (isCheckReport(value)) {
    printCheckReport(io, value);
  } else if (isConfirmReport(value)) {
    printConfirmReport(io, value);
  } else if (isReleaseReport(value)) {
    printReleaseReport(io, value);
  } else if (isLedgerReport(value)) {
    printLedgerReport(io, value);
  } else if (isRpcReport(value)) {
    printRpcReport(io, value);
  } else {
    outputJson(io, value);
  }
}

function outputJson(io: CliIO, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

function printCheckReport(io: CliIO, report: CheckReport & Partial<Pick<ReserveReport, "ledger">>): void {
  writeLine(io, report.ok ? "Decision: OK" : "Decision: BLOCKED");
  writeLine(io, `Reason: ${report.reason}`);
  writeLine(io, `Message: ${report.message}`);
  if (report.selected) {
    const selected = report.selected;
    writeLine(
      io,
      `Selected: [${selected.index}] ${selected.scheme} on ${selected.networkName} (${selected.network})`,
    );
    writeLine(
      io,
      `  Amount: ${selected.amountDecimal} ${selected.symbol} (${selected.amount} atomic units)`,
    );
    writeLine(io, `  Payee: ${selected.payTo}`);
    writeLine(
      io,
      `  EIP-712: ${selected.eip712Name} version ${selected.eip712Version}, max ${selected.maxTimeoutSeconds}s`,
    );
  }
  if (report.payment) {
    const payment = report.payment;
    writeLine(io, `Payer: ${payment.payer}`);
    writeLine(io, `Nonce: ${payment.nonce}`);
    writeLine(io, `Valid before: ${payment.validBefore}`);
    writeLine(io, `Signature valid: ${payment.signatureValid ? "yes" : "no"}`);
    writeLine(io, `Authorization valid: ${payment.authorizationValid ? "yes" : "no"}`);
    if (payment.eip712Digest) {
      writeLine(io, `EIP-712 digest: ${payment.eip712Digest}`);
    }
  }
  if (report.budgets && report.budgets.length > 0) {
    writeLine(io, "Budgets after this payment:");
    for (const budget of report.budgets) {
      writeLine(
        io,
        `  ${budget.budgetId} (${budget.window}): used ${budget.used}, after ${budget.after}, remaining ${budget.remaining}${budget.exceeded ? " [EXCEEDED]" : ""}`,
      );
    }
  }
  if (report.candidates.length > 0 && (report.candidates.length > 1 || !report.ok)) {
    writeLine(io, "Advertised options:");
    for (const candidate of report.candidates) {
      const networkName = candidate.chainName ?? candidate.network ?? "unknown";
      const symbol = candidate.symbol ?? candidate.asset;
      const amount = candidate.amountDecimal
        ? `${candidate.amountDecimal} ${symbol}`
        : `${candidate.amount} atomic units`;
      writeLine(
        io,
        `  [${candidate.index}] ${candidate.ok ? "OK" : "BLOCKED"} ${candidate.code} | ${networkName} | ${amount} -> ${candidate.payTo}`,
      );
    }
  }
  if (report.issues.length > 0 && !report.ok) {
    writeLine(io, "Issues:");
    for (const issue of report.issues) {
      const prefix = issue.index !== undefined ? `[${issue.index}] ` : issue.field ? `${issue.field}: ` : "";
      writeLine(io, `  - ${issue.code}: ${prefix}${issue.message}`);
    }
  }
  if ("ledger" in report && report.ledger) {
    writeLine(
      io,
      `Ledger: ${report.ledger.written ? "reservation written" : "no reservation written"} (${report.ledger.file})`,
    );
    if (report.ledger.reservationId) {
      writeLine(io, `Reservation id: ${report.ledger.reservationId}`);
    }
  }
  if (report.warnings.length > 0) {
    writeLine(io, "Warnings:");
    for (const warning of report.warnings) {
      writeLine(io, `  - ${warning}`);
    }
  }
  writeLine(io, "Payment sent: no (this tool never signs or sends).");
}

function printConfirmReport(io: CliIO, report: ConfirmReport): void {
  writeLine(io, report.ok ? "Decision: OK" : "Decision: BLOCKED");
  writeLine(io, `Reason: ${report.reason}`);
  writeLine(io, `Message: ${report.message}`);
  writeLine(io, `Reservation: ${report.reservationId}`);
  if (report.txHash) {
    writeLine(io, `Transaction: ${report.txHash}`);
  }
  if (report.verification) {
    const verification = report.verification;
    if (verification.blockNumber !== undefined) {
      writeLine(io, `Block: ${verification.blockNumber}`);
    }
    if (verification.confirmations !== undefined) {
      writeLine(io, `Confirmations: ${verification.confirmations}`);
    }
    if (verification.network) {
      const network = resolveKiteNetwork(verification.network);
      if (network && report.txHash) {
        writeLine(io, `Explorer: ${network.explorerUrl}/tx/${report.txHash}`);
      }
    }
    writeLine(io, `Signature matched: ${verification.signatureMatched ? "yes" : "no"}`);
    writeLine(io, `Transfer log matched: ${verification.transferLogMatched ? "yes" : "no"}`);
    writeLine(io, `Canonical block: ${verification.canonicalBlock ? "yes" : "no"}`);
  }
  if (report.warnings.length > 0) {
    writeLine(io, "Warnings:");
    for (const warning of report.warnings) {
      writeLine(io, `  - ${warning}`);
    }
  }
  writeLine(io, "Payment sent: no (this tool never signs or sends).");
}

function printReleaseReport(io: CliIO, report: ReleaseReport): void {
  writeLine(io, report.ok ? "Decision: OK" : "Decision: BLOCKED");
  writeLine(io, `Reason: ${report.reason}`);
  writeLine(io, `Message: ${report.message}`);
  writeLine(io, `Reservation: ${report.reservationId}`);
  if (report.warnings.length > 0) {
    writeLine(io, "Warnings:");
    for (const warning of report.warnings) {
      writeLine(io, `  - ${warning}`);
    }
  }
  writeLine(io, "Payment sent: no (this tool never signs or sends).");
}

function printLedgerReport(io: CliIO, report: LedgerReport): void {
  writeLine(io, `Ledger: ${report.ledgerFile}`);
  writeLine(io, `Generated: ${report.generatedAt}`);
  writeLine(io, `Events: ${report.eventCount}`);
  writeLine(
    io,
    `Reservations: ${report.counts.reserved} reserved, ${report.counts.committed} committed, ${report.counts.released} released`,
  );
  if (report.totals.length > 0) {
    writeLine(io, "Totals:");
    for (const total of report.totals) {
      const label = total.symbol
        ? `${total.symbol} on ${total.network}`
        : total.asset;
      writeLine(
        io,
        `  ${label}: active ${total.activeDecimal ?? total.active} (${total.active} atomic), committed ${total.committedDecimal ?? total.committed}`,
      );
    }
  }
  if (report.budgets && report.budgets.length > 0) {
    writeLine(io, "Budgets:");
    for (const asset of report.budgets) {
      writeLine(io, `  ${asset.key}`);
      for (const budget of asset.budgets) {
        writeLine(
          io,
          `    ${budget.budgetId} (${budget.window}): used ${budget.usedDecimal}, remaining ${budget.remainingDecimal}, limit ${budget.limitDecimal}`,
        );
      }
    }
  }
  if (report.reservations.length > 0) {
    writeLine(io, "Reservations:");
    for (const reservation of report.reservations) {
      const amount = reservation.amountDecimal
        ? `${reservation.amountDecimal} ${reservation.symbol ?? ""}`.trim()
        : reservation.amount;
      writeLine(
        io,
        `  ${reservation.id} ${reservation.status} ${reservation.at} ${amount} -> ${reservation.payTo}${reservation.txHash ? ` tx=${reservation.txHash}` : ""}`,
      );
    }
  }
}

function printRpcReport(io: CliIO, report: RpcCheckReport): void {
  writeLine(io, report.ok ? "Decision: OK" : "Decision: BLOCKED");
  writeLine(io, `Reason: ${report.reason}`);
  writeLine(io, `Message: ${report.message}`);
  writeLine(io, `Network: ${report.chainName} (${report.network})`);
  if (report.chainId !== undefined) {
    writeLine(io, `RPC chain id: ${report.chainId}`);
  }
  if (report.blockNumber !== undefined) {
    writeLine(io, `Latest block: ${report.blockNumber}`);
  }
  writeLine(io, "Payment sent: no (this tool never signs or sends).");
}

function printCheckFailure(
  io: CliIO,
  json: boolean,
  reason: string,
  message: string,
  ledgerFile?: string,
): number {
  const report: CheckReport & { ledger?: { file: string; written: false } } = {
    ok: false,
    scope: "payer-preflight",
    reason,
    message,
    issues: [{ code: reason, message }],
    candidates: [],
    warnings: [],
    paymentSent: false,
    ...(ledgerFile ? { ledger: { file: ledgerFile, written: false } } : {}),
  };
  output(io, json, report);
  return 1;
}

function confirmFailureReport(
  reservationId: string,
  reason: string,
  message: string,
  txHash?: string,
): ConfirmReport {
  return {
    ok: false,
    scope: "settlement-confirmation",
    reason,
    message,
    reservationId,
    ...(txHash ? { txHash } : {}),
    alreadyCommitted: false,
    paymentSent: false,
    warnings: [],
  };
}

function isCheckReport(value: unknown): value is CheckReport {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { scope?: unknown }).scope === "payer-preflight"
  );
}

function isConfirmReport(value: unknown): value is ConfirmReport {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { scope?: unknown }).scope === "settlement-confirmation"
  );
}

function isReleaseReport(value: unknown): value is ReleaseReport {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { scope?: unknown }).scope === "release-reservation"
  );
}

function isLedgerReport(value: unknown): value is LedgerReport {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { scope?: unknown }).scope === "ledger-report"
  );
}

function isRpcReport(value: unknown): value is RpcCheckReport {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { scope?: unknown }).scope === "rpc-check"
  );
}

function writeLine(io: CliIO, line: string): void {
  io.stdout(`${line}\n`);
}

const modulePath = path.resolve(fileURLToPath(import.meta.url));
const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath.toLowerCase() === modulePath.toLowerCase()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`Unexpected error: ${(error as Error).message}\n`);
      process.exitCode = 2;
    });
}
