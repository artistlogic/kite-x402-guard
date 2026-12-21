import { randomUUID } from "node:crypto";
import {
  InputError,
} from "./errors.js";
import type {
  ChallengeSummary,
  PaymentRequired,
  PaymentRequirement,
} from "./challenge.js";
import { summarizeChallenge, sameRequirement } from "./challenge.js";
import {
  formatAtomicAmount,
  policyAssetKey,
  resolveKiteNetwork,
  type KiteNetwork,
} from "./networks.js";
import type {
  AssetLimitPolicy,
  BudgetPolicy,
  GuardPolicy,
} from "./policy.js";
import {
  findAssetPolicy,
  payeeAllowed,
  policyHasBudgets,
} from "./policy.js";
import type {
  LedgerSnapshot,
  LedgerStore,
  ReserveLedgerEvent,
  ReservationStatus,
} from "./ledger.js";
import {
  authorizationKey,
  spendInWindow,
  windowStart,
} from "./ledger.js";
import type { PaymentPayload, PaymentVerification, SettlementResponse } from "./payment.js";
import { verifyPaymentAuthorization } from "./payment.js";
import type { SettlementVerification } from "./rpc.js";
import type { KiteRpcClient } from "./rpc.js";
import { createKiteRpcClient, verifySettlementTransaction } from "./rpc.js";
import type { GuardIssue } from "./types.js";
import { normalizeAddress, sameAddress } from "./validation.js";

export interface BudgetStatus {
  budgetId: string;
  window: "day" | "month";
  limit: string;
  used: string;
  after: string;
  remaining: string;
  exceeded: boolean;
}

export interface CandidateSummary {
  index: number;
  ok: boolean;
  code: string;
  message: string;
  scheme: string;
  network?: string;
  chainName?: string;
  asset: string;
  symbol?: string;
  amount: string;
  amountDecimal?: string;
  payTo: string;
  maxTimeoutSeconds: number;
  budgets: BudgetStatus[];
  issues: GuardIssue[];
}

export interface SelectedSummary {
  index: number;
  network: string;
  networkName: string;
  scheme: string;
  asset: string;
  symbol: string;
  amount: string;
  amountDecimal: string;
  payTo: string;
  maxTimeoutSeconds: number;
  resourceUrl?: string;
  eip712Name: string;
  eip712Version: string;
}

export interface PaymentSummary {
  x402Version: 2;
  payer: string;
  payTo: string;
  amount: string;
  amountDecimal?: string;
  nonce: string;
  validAfter: string;
  validBefore: string;
  signatureValid: boolean;
  authorizationValid: boolean;
  signer?: string;
  eip712Digest?: string;
}

export interface CheckReport {
  ok: boolean;
  scope: "payer-preflight";
  reason: string;
  message: string;
  issues: GuardIssue[];
  selectedIndex?: number;
  selected?: SelectedSummary;
  payment?: PaymentSummary;
  budgets?: BudgetStatus[];
  candidates: CandidateSummary[];
  warnings: string[];
  paymentSent: false;
}

export interface ReserveReport extends CheckReport {
  ledger: {
    file: string;
    written: boolean;
    reservationId?: string;
  };
}

export interface ConfirmReport {
  ok: boolean;
  scope: "settlement-confirmation";
  reason: string;
  message: string;
  reservationId: string;
  txHash?: string;
  verification?: SettlementVerification;
  alreadyCommitted: boolean;
  paymentSent: false;
  warnings: string[];
}

export interface ReleaseReport {
  ok: boolean;
  scope: "release-reservation";
  reason: string;
  message: string;
  reservationId: string;
  alreadyReleased: boolean;
  paymentSent: false;
  warnings: string[];
}

export interface LedgerReservationSummary {
  id: string;
  status: ReservationStatus;
  at: string;
  network: string;
  chainName?: string;
  asset: string;
  symbol?: string;
  payer: string;
  payTo: string;
  amount: string;
  amountDecimal?: string;
  nonce: string;
  validBefore: string;
  txHash?: string;
  blockNumber?: number;
  confirmations?: number;
  releaseReason?: string;
}

export interface LedgerTotal {
  network: string;
  chainName?: string;
  asset: string;
  symbol?: string;
  reserved: string;
  committed: string;
  active: string;
  released: string;
  activeDecimal?: string;
  committedDecimal?: string;
}

export interface BudgetReport {
  budgetId: string;
  window: "day" | "month";
  limit: string;
  used: string;
  remaining: string;
  windowStart: string;
  limitDecimal: string;
  usedDecimal: string;
  remainingDecimal: string;
}

export interface LedgerReport {
  ok: true;
  scope: "ledger-report";
  ledgerFile: string;
  generatedAt: string;
  eventCount: number;
  counts: Record<ReservationStatus, number>;
  reservations: LedgerReservationSummary[];
  totals: LedgerTotal[];
  budgets?: Array<{
    key: string;
    network: string;
    chainName?: string;
    asset: string;
    symbol?: string;
    budgets: BudgetReport[];
  }>;
  warnings: string[];
}

interface CandidateEvaluation {
  index: number;
  ok: boolean;
  issues: GuardIssue[];
  requirement: PaymentRequirement;
  network?: KiteNetwork;
  assetPolicy?: AssetLimitPolicy;
  budgets: BudgetStatus[];
  payTo?: string;
}

export interface CheckPaymentOptions {
  policy: GuardPolicy;
  challenge: PaymentRequired;
  payment?: PaymentPayload;
  ledger?: LedgerStore;
  nowMs?: number;
}

export interface ReservePaymentOptions {
  policy: GuardPolicy;
  challenge: PaymentRequired;
  payment: PaymentPayload;
  ledger: LedgerStore;
  nowMs?: number;
}

export interface ConfirmSettlementOptions {
  ledger: LedgerStore;
  reservationId: string;
  rpc?: KiteRpcClient;
  rpcUrl?: string;
  minConfirmations?: number;
  txHash?: string;
  settlementResponse?: SettlementResponse;
  nowMs?: number;
}

export interface ReleaseReservationOptions {
  ledger: LedgerStore;
  reservationId: string;
  reason: string;
  nowMs?: number;
}

export function inspectChallenge(challenge: PaymentRequired): ChallengeSummary {
  return summarizeChallenge(challenge);
}

export async function checkPayment(options: CheckPaymentOptions): Promise<CheckReport> {
  const snapshot = options.ledger ? await options.ledger.readSnapshot() : undefined;
  return evaluatePaymentCheck({
    policy: options.policy,
    challenge: options.challenge,
    ...(options.payment ? { payment: options.payment } : {}),
    snapshot,
    nowMs: options.nowMs ?? Date.now(),
  });
}

export async function reservePayment(
  options: ReservePaymentOptions,
): Promise<ReserveReport> {
  const nowMs = options.nowMs ?? Date.now();
  return options.ledger.mutate<ReserveReport>(async (snapshot, append) => {
    const report = evaluatePaymentCheck({
      policy: options.policy,
      challenge: options.challenge,
      payment: options.payment,
      nowMs,
      snapshot,
    });

    if (!report.ok) {
      return {
        ...report,
        ledger: {
          file: options.ledger.filePath,
          written: false,
        },
      };
    }
    if (report.selectedIndex === undefined) {
      return {
        ...report,
        ok: false,
        reason: "no_selection",
        message: "No payment option was selected for reservation.",
        ledger: { file: options.ledger.filePath, written: false },
      };
    }

    const chain = resolveKiteNetwork(options.payment.accepted.network);
    const digest = report.payment?.eip712Digest;
    if (!chain || !digest) {
      return {
        ...report,
        ok: false,
        reason: "reservation_unavailable",
        message: "The verified payment did not contain a pinned Kite network and EIP-712 digest.",
        ledger: { file: options.ledger.filePath, written: false },
      };
    }

    const authorization = options.payment.payload.authorization;
    const id = randomUUID();
    const event: ReserveLedgerEvent = {
      version: 1,
      type: "reserve",
      id,
      at: nowMs,
      key: authorizationKey(chain.network, chain.asset, authorization.from, authorization.nonce),
      network: chain.network,
      asset: chain.asset,
      payer: authorization.from,
      payTo: authorization.to,
      amount: authorization.value,
      nonce: authorization.nonce,
      validAfter: authorization.validAfter,
      validBefore: authorization.validBefore,
      signature: options.payment.payload.signature,
      digest,
    };
    await append(event);

    return {
      ...report,
      ledger: {
        file: options.ledger.filePath,
        written: true,
        reservationId: id,
      },
      warnings: [
        ...report.warnings,
        "The authorization is now reserved against the ledger budget. Send the payment and then confirm the settlement receipt.",
      ],
    };
  });
}

export async function confirmSettlement(
  options: ConfirmSettlementOptions,
): Promise<ConfirmReport> {
  const minConfirmations = options.minConfirmations ?? 1;
  const warnings: string[] = [];
  const snapshot = await options.ledger.readSnapshot();
  const reservation = snapshot.byId.get(options.reservationId);

  const failure = (
    reason: string,
    message: string,
    txHash?: string,
    verification?: SettlementVerification,
  ): ConfirmReport => ({
    ok: false,
    scope: "settlement-confirmation",
    reason,
    message,
    reservationId: options.reservationId,
    ...(txHash ? { txHash } : {}),
    ...(verification ? { verification } : {}),
    alreadyCommitted: false,
    paymentSent: false,
    warnings,
  });

  if (!reservation) {
    return failure("reservation_not_found", `No ledger reservation has id ${options.reservationId}.`);
  }
  if (reservation.status === "released") {
    return failure("reservation_released", "The reservation was released and cannot be confirmed.");
  }
  if (reservation.status === "committed") {
    return failure(
      "reservation_already_settled",
      `The reservation is already settled by transaction ${reservation.txHash ?? "unknown"}.`,
      reservation.txHash,
    );
  }

  let txHash = options.txHash;
  if (options.settlementResponse) {
    const response = options.settlementResponse;
    if (!response.success) {
      return failure(
        "settlement_not_successful",
        "The settlement response does not report success.",
        response.transaction,
      );
    }
    if (txHash && txHash.toLowerCase() !== response.transaction.toLowerCase()) {
      return failure(
        "settlement_response_mismatch",
        "--tx and the settlement response name different transactions.",
        txHash,
      );
    }
    if (response.network !== reservation.network) {
      return failure(
        "settlement_response_mismatch",
        "The settlement response network does not match the reserved network.",
        response.transaction,
      );
    }
    if (response.payer && !sameAddress(response.payer, reservation.payer)) {
      return failure(
        "settlement_response_mismatch",
        "The settlement response payer does not match the reserved payer.",
        response.transaction,
      );
    }
    if (response.amount && response.amount !== reservation.amount) {
      return failure(
        "settlement_response_mismatch",
        "The settlement response amount does not match the reserved amount.",
        response.transaction,
      );
    }
    txHash = response.transaction;
  }
  if (!txHash) {
    throw new InputError(
      "invalid_input",
      "confirm requires --tx or --response so there is a transaction to verify.",
    );
  }

  const network = resolveKiteNetwork(reservation.network);
  if (!network) {
    return failure("unsupported_network", "The reservation does not name a supported Kite network.");
  }
  const rpc =
    options.rpc ??
    createKiteRpcClient(options.rpcUrl ?? network.rpcUrl);

  const verification = await verifySettlementTransaction({
    rpc,
    reservation: {
      network: reservation.network,
      asset: reservation.asset,
      payer: reservation.payer,
      payTo: reservation.payTo,
      amount: reservation.amount,
      nonce: reservation.nonce,
      validAfter: reservation.validAfter,
      validBefore: reservation.validBefore,
      signature: reservation.signature,
    },
    txHash,
    minConfirmations,
  });

  if (!verification.ok) {
    return failure(verification.reason, verification.message, txHash, verification);
  }
  const verifiedBlockNumber = verification.blockNumber;
  const verifiedConfirmations = verification.confirmations;
  if (verifiedBlockNumber === undefined || verifiedConfirmations === undefined) {
    return failure(
      "verification_incomplete",
      "Settlement verification did not return a block number and confirmation count.",
      txHash,
      verification,
    );
  }

  const nowMs = options.nowMs ?? Date.now();
  return options.ledger.mutate<ConfirmReport>(async (current, append) => {
    const latest = current.byId.get(options.reservationId);
    if (!latest) {
      return failure("reservation_not_found", `No ledger reservation has id ${options.reservationId}.`, txHash, verification);
    }
    if (latest.status === "committed") {
      if (latest.txHash && latest.txHash.toLowerCase() === txHash.toLowerCase()) {
        return {
          ok: true,
          scope: "settlement-confirmation",
          reason: "already_settled",
          message: "This settlement was already confirmed by another operation.",
          reservationId: options.reservationId,
          txHash,
          verification,
          alreadyCommitted: true,
          paymentSent: false,
          warnings,
        };
      }
      return failure(
        "reservation_conflict",
        `The reservation was already settled by a different transaction ${latest.txHash ?? "unknown"}.`,
        txHash,
        verification,
      );
    }
    if (latest.status === "released") {
      return failure("reservation_released", "The reservation was released before confirmation.", txHash, verification);
    }

    await append({
      version: 1,
      type: "commit",
      id: randomUUID(),
      at: nowMs,
      reservationId: options.reservationId,
      txHash,
      blockNumber: verifiedBlockNumber,
      confirmations: verifiedConfirmations,
    });

    return {
      ok: true,
      scope: "settlement-confirmation",
      reason: "settled",
      message: verification.message,
      reservationId: options.reservationId,
      txHash,
      verification,
      alreadyCommitted: false,
      paymentSent: false,
      warnings,
    };
  });
}

export async function releaseReservation(
  options: ReleaseReservationOptions,
): Promise<ReleaseReport> {
  if (options.reason.trim().length === 0 || options.reason.length > 500) {
    throw new InputError(
      "invalid_input",
      "release requires a non-empty reason of at most 500 characters.",
    );
  }
  const nowMs = options.nowMs ?? Date.now();
  return options.ledger.mutate<ReleaseReport>(async (snapshot, append) => {
    const reservation = snapshot.byId.get(options.reservationId);
    const failure = (reason: string, message: string): ReleaseReport => ({
      ok: false,
      scope: "release-reservation",
      reason,
      message,
      reservationId: options.reservationId,
      alreadyReleased: false,
      paymentSent: false,
      warnings: [],
    });
    if (!reservation) {
      return failure("reservation_not_found", `No ledger reservation has id ${options.reservationId}.`);
    }
    if (reservation.status === "committed") {
      return failure(
        "reservation_already_settled",
        "A settled reservation cannot be released; the on-chain payment already happened.",
      );
    }
    if (reservation.status === "released") {
      return {
        ok: true,
        scope: "release-reservation",
        reason: "already_released",
        message: "The reservation was already released.",
        reservationId: options.reservationId,
        alreadyReleased: true,
        paymentSent: false,
        warnings: [],
      };
    }

    await append({
      version: 1,
      type: "release",
      id: randomUUID(),
      at: nowMs,
      reservationId: options.reservationId,
      reason: options.reason,
    });

    return {
      ok: true,
      scope: "release-reservation",
      reason: "released",
      message: "The reservation was released. Releasing does not revoke the signed authorization or undo an on-chain transfer.",
      reservationId: options.reservationId,
      alreadyReleased: false,
      paymentSent: false,
      warnings: [
        "Use a fresh authorization nonce after a release. The ledger will reject reusing the released authorization.",
      ],
    };
  });
}

export async function buildLedgerReport(
  ledger: LedgerStore,
  policy?: GuardPolicy,
  nowMs = Date.now(),
): Promise<LedgerReport> {
  const snapshot = await ledger.readSnapshot();
  return ledgerReportFromSnapshot(ledger.filePath, snapshot, policy, nowMs);
}

export function ledgerReportFromSnapshot(
  ledgerFile: string,
  snapshot: LedgerSnapshot,
  policy?: GuardPolicy,
  nowMs = Date.now(),
): LedgerReport {
  const counts: Record<ReservationStatus, number> = {
    reserved: 0,
    committed: 0,
    released: 0,
  };
  const totals = new Map<
    string,
    {
      network: string;
      asset: string;
      symbol?: string;
      chainName?: string;
      reserved: bigint;
      committed: bigint;
      released: bigint;
    }
  >();

  const reservations: LedgerReservationSummary[] = snapshot.reservations.map((reservation) => {
    counts[reservation.status] += 1;
    const chain = resolveKiteNetwork(reservation.network);
    const totalKey = policyAssetKey(reservation.network, reservation.asset);
    let total = totals.get(totalKey);
    if (!total) {
      total = {
        network: reservation.network,
        asset: reservation.asset,
        ...(chain ? { symbol: chain.symbol, chainName: chain.name } : {}),
        reserved: 0n,
        committed: 0n,
        released: 0n,
      };
      totals.set(totalKey, total);
    }
    const amount = BigInt(reservation.amount);
    if (reservation.status === "reserved") {
      total.reserved += amount;
    } else if (reservation.status === "committed") {
      total.committed += amount;
    } else {
      total.released += amount;
    }

    return {
      id: reservation.id,
      status: reservation.status,
      at: new Date(reservation.at).toISOString(),
      network: reservation.network,
      ...(chain ? { chainName: chain.name, symbol: chain.symbol } : {}),
      asset: reservation.asset,
      payer: reservation.payer,
      payTo: reservation.payTo,
      amount: reservation.amount,
      ...(chain
        ? { amountDecimal: formatAtomicAmount(reservation.amount, chain.decimals) }
        : {}),
      nonce: reservation.nonce,
      validBefore: reservation.validBefore,
      ...(reservation.txHash ? { txHash: reservation.txHash } : {}),
      ...(reservation.blockNumber !== undefined
        ? { blockNumber: reservation.blockNumber }
        : {}),
      ...(reservation.confirmations !== undefined
        ? { confirmations: reservation.confirmations }
        : {}),
      ...(reservation.releaseReason ? { releaseReason: reservation.releaseReason } : {}),
    };
  });

  const totalRows: LedgerTotal[] = [...totals.values()].map((total) => {
    const chain = resolveKiteNetwork(total.network);
    const active = total.reserved + total.committed;
    return {
      network: total.network,
      ...(total.chainName ? { chainName: total.chainName } : {}),
      asset: total.asset,
      ...(total.symbol ? { symbol: total.symbol } : {}),
      reserved: total.reserved.toString(),
      committed: total.committed.toString(),
      active: active.toString(),
      released: total.released.toString(),
      ...(chain
        ? {
            activeDecimal: formatAtomicAmount(active.toString(), chain.decimals),
            committedDecimal: formatAtomicAmount(
              total.committed.toString(),
              chain.decimals,
            ),
          }
        : {}),
    };
  });

  let budgets: LedgerReport["budgets"];
  if (policy) {
    const rows: NonNullable<LedgerReport["budgets"]> = [];
    for (const limit of Object.values(policy.limits)) {
      if (limit.budgets.length === 0) {
        continue;
      }
      const chain = resolveKiteNetwork(limit.network);
      const budgetsForAsset = limit.budgets.map((budget) =>
        buildBudgetReport(snapshot, limit, budget, nowMs),
      );
      rows.push({
        key: limit.key,
        network: limit.network,
        ...(chain ? { chainName: chain.name, symbol: chain.symbol } : {}),
        asset: limit.asset,
        budgets: budgetsForAsset,
      });
    }
    budgets = rows;
  }

  return {
    ok: true,
    scope: "ledger-report",
    ledgerFile,
    generatedAt: new Date(nowMs).toISOString(),
    eventCount: snapshot.events.length,
    counts,
    reservations,
    totals: totalRows,
    ...(budgets ? { budgets } : {}),
    warnings: [],
  };
}

function buildBudgetReport(
  snapshot: LedgerSnapshot,
  limit: AssetLimitPolicy,
  budget: BudgetPolicy,
  nowMs: number,
): BudgetReport {
  const used = spendInWindow(snapshot, limit.network, limit.asset, budget.window, nowMs);
  const cap = BigInt(budget.limit);
  const remaining = used >= cap ? 0n : cap - used;
  const chain = resolveKiteNetwork(limit.network);
  const decimals = chain?.decimals ?? 0;
  return {
    budgetId: budget.id,
    window: budget.window,
    limit: budget.limit,
    used: used.toString(),
    remaining: remaining.toString(),
    windowStart: new Date(windowStart(budget.window, nowMs)).toISOString(),
    limitDecimal: formatAtomicAmount(budget.limit, decimals),
    usedDecimal: formatAtomicAmount(used.toString(), decimals),
    remainingDecimal: formatAtomicAmount(remaining.toString(), decimals),
  };
}

function evaluatePaymentCheck(options: {
  policy: GuardPolicy;
  challenge: PaymentRequired;
  payment?: PaymentPayload;
  snapshot?: LedgerSnapshot;
  nowMs: number;
}): CheckReport {
  const { policy, challenge, payment, snapshot, nowMs } = options;
  const warnings: string[] = [];
  if (!snapshot) {
    warnings.push(
      "Replay and budget state were not evaluated because no ledger was supplied.",
    );
  }

  const evaluations = challenge.accepts.map((requirement, index) =>
    evaluateCandidate({
      policy,
      challenge,
      requirement,
      index,
      snapshot,
      nowMs,
    }),
  );
  const candidates = evaluations.map(toCandidateSummary);

  if (!payment) {
    const selected = evaluations.find((candidate) => candidate.ok);
    if (selected) {
      return {
        ok: true,
        scope: "payer-preflight",
        reason: "ok",
        message:
          "The challenge contains a policy-compliant payment option; no payment signature was checked.",
        issues: [],
        selectedIndex: selected.index,
        selected: toSelectedSummary(selected, challenge),
        budgets: selected.budgets,
        candidates,
        warnings: [
          ...warnings,
          "No payment payload was supplied; signature, authorization expiry, and replay checks were not run.",
        ],
        paymentSent: false,
      };
    }

    const issues = evaluations.flatMap((candidate) =>
      candidate.issues.map((issue) => ({ ...issue, index: candidate.index })),
    );
    return {
      ok: false,
      scope: "payer-preflight",
      reason: "no_acceptable_requirement",
      message: "No advertised payment option satisfies the configured policy.",
      issues: issues.length > 0 ? issues : [
        {
          code: "no_acceptable_requirement",
          message: "No advertised payment option satisfies the configured policy.",
        },
      ],
      candidates,
      warnings,
      paymentSent: false,
    };
  }

  const matchIndex = challenge.accepts.findIndex((requirement) =>
    sameRequirement(requirement, payment.accepted),
  );
  if (matchIndex < 0) {
    return {
      ok: false,
      scope: "payer-preflight",
      reason: "accepted_requirements_mismatch",
      message: "payment.accepted does not match any option in the 402 challenge.",
      issues: [
        {
          code: "accepted_requirements_mismatch",
          message: "payment.accepted does not match any option in the 402 challenge.",
        },
      ],
      candidates,
      payment: toPaymentSummary(payment, undefined, undefined),
      warnings,
      paymentSent: false,
    };
  }

  const candidate = evaluations[matchIndex];
  if (!candidate) {
    throw new Error("Internal error: selected candidate is missing.");
  }

  const finalIssues: GuardIssue[] = [...candidate.issues];
  let verification: PaymentVerification | undefined;
  const chain = candidate.network;
  const amountDecimal = chain
    ? formatAtomicAmount(payment.accepted.amount, chain.decimals)
    : undefined;

  if (challenge.resource && payment.resource && challenge.resource.url !== payment.resource.url) {
    finalIssues.push({
      code: "resource_mismatch",
      message: "payment.resource.url does not match the challenge resource URL.",
      field: "payment.resource.url",
    });
  }

  if (chain) {
    const maxLifetime = candidate.assetPolicy
      ? Math.min(
          candidate.assetPolicy.maxAuthorizationLifetimeSeconds,
          challenge.accepts[matchIndex]?.maxTimeoutSeconds ?? 0,
        )
      : challenge.accepts[matchIndex]?.maxTimeoutSeconds ?? 0;

    verification = verifyPaymentAuthorization({
      payment,
      network: chain,
      nowMs,
      clockSkewSeconds: policy.clockSkewSeconds,
      maxAuthorizationLifetimeSeconds: maxLifetime,
      expectedPayer: policy.payer,
    });
    finalIssues.push(...verification.issues);

    if (snapshot) {
      const key = authorizationKey(
        chain.network,
        chain.asset,
        payment.payload.authorization.from,
        payment.payload.authorization.nonce,
      );
      const existing = snapshot.byKey.get(key);
      if (existing) {
        if (existing.status === "reserved") {
          finalIssues.push({
            code: "authorization_already_reserved",
            message: "This authorization nonce is already reserved in the ledger.",
          });
        } else if (existing.status === "committed") {
          finalIssues.push({
            code: "authorization_already_settled",
            message: "This authorization nonce is already settled in the ledger.",
          });
        } else {
          finalIssues.push({
            code: "authorization_already_used",
            message:
              "This authorization nonce was already used in the ledger; create a fresh authorization nonce.",
          });
        }
      }
    }
  }

  if (!snapshot && policyHasBudgets(policy)) {
    finalIssues.push({
      code: "ledger_required",
      message: "The policy defines budgets; supply a ledger to evaluate them.",
    });
  }

  const uniqueIssues = dedupeIssues(finalIssues);
  const ok = candidate.ok && uniqueIssues.length === 0;
  const paymentSummary = toPaymentSummary(
    payment,
    chain,
    verification,
    amountDecimal,
  );

  return {
    ok,
    scope: "payer-preflight",
    reason: ok ? "ok" : uniqueIssues[0]?.code ?? "rejected",
    message: ok
      ? "Payment preflight passed under the configured policy."
      : uniqueIssues[0]?.message ?? "Payment preflight failed.",
    issues: uniqueIssues,
    selectedIndex: matchIndex,
    ...(chain
      ? { selected: toSelectedSummary(candidate, challenge) }
      : {}),
    payment: paymentSummary,
    budgets: candidate.budgets,
    candidates,
    warnings,
    paymentSent: false,
  };
}

function evaluateCandidate(input: {
  policy: GuardPolicy;
  challenge: PaymentRequired;
  requirement: PaymentRequirement;
  index: number;
  snapshot?: LedgerSnapshot;
  nowMs: number;
}): CandidateEvaluation {
  const { policy, challenge, requirement, index, snapshot, nowMs } = input;
  const issues: GuardIssue[] = [];
  const add = (code: string, message: string, field?: string): void => {
    issues.push({ code, message, ...(field ? { field } : {}) });
  };

  if (requirement.scheme !== "exact") {
    add(
      "unsupported_scheme",
      `Option ${index} uses scheme ${requirement.scheme}; only exact is supported.`,
    );
    return {
      index,
      ok: false,
      issues,
      requirement,
      budgets: [],
    };
  }

  const chain = resolveKiteNetwork(requirement.network);
  if (!chain || requirement.network !== chain.network) {
    add(
      "unsupported_network",
      `Option ${index} does not name a supported Kite x402 v2 network.`,
    );
    return {
      index,
      ok: false,
      issues,
      requirement,
      budgets: [],
    };
  }

  if (requirement.asset.toLowerCase() !== chain.assetLower) {
    add(
      "unsupported_asset",
      `Option ${index} does not use ${chain.symbol} on ${chain.name}.`,
    );
    return {
      index,
      ok: false,
      issues,
      requirement,
      network: chain,
      budgets: [],
    };
  }

  const assetPolicy = findAssetPolicy(policy, chain.network, chain.asset);
  if (!assetPolicy) {
    add(
      "asset_not_allowed",
      `Policy has no limit entry for ${chain.symbol} on ${chain.name}.`,
    );
    return {
      index,
      ok: false,
      issues,
      requirement,
      network: chain,
      budgets: [],
    };
  }

  const payTo = normalizeAddress(requirement.payTo);
  if (!payTo) {
    add(
      "invalid_payee",
      `Option ${index} payTo is not a nonzero EVM address.`,
      "payTo",
    );
  } else if (!payeeAllowed(policy, payTo)) {
    add(
      "payee_not_allowed",
      `Payee ${payTo} is not in policy.allowedPayees.`,
      "payTo",
    );
  }

  const extra = requirement.extra;
  if (extra.name !== chain.eip712Name || extra.version !== chain.eip712Version) {
    add(
      "asset_metadata_mismatch",
      `Option ${index} EIP-712 domain must be ${chain.eip712Name} version ${chain.eip712Version}.`,
      "extra",
    );
  }

  if (policy.allowedResourceHosts.length > 0) {
    const resource = challenge.resource;
    let host: string | undefined;
    if (resource) {
      try {
        host = new URL(resource.url).hostname.toLowerCase();
      } catch {
        host = undefined;
      }
    }
    if (!host || !policy.allowedResourceHosts.includes(host)) {
      add(
        "resource_host_not_allowed",
        "The challenge resource host is not in policy.allowedResourceHosts.",
        "resource.url",
      );
    }
  }

  if (requirement.maxTimeoutSeconds > assetPolicy.maxChallengeTimeoutSeconds) {
    add(
      "challenge_timeout_exceeds_policy",
      `Challenge timeout ${requirement.maxTimeoutSeconds}s exceeds the policy cap of ${assetPolicy.maxChallengeTimeoutSeconds}s.`,
      "maxTimeoutSeconds",
    );
  }

  const amount = BigInt(requirement.amount);
  if (amount > BigInt(assetPolicy.maxPerPayment)) {
    add(
      "per_payment_limit_exceeded",
      `Amount ${amount.toString()} atomic units exceeds maxPerPayment ${assetPolicy.maxPerPayment}.`,
      "amount",
    );
  }

  const budgets: BudgetStatus[] = [];
  if (assetPolicy.budgets.length > 0) {
    if (!snapshot) {
      add(
        "ledger_required",
        "The policy defines budgets; supply a ledger to evaluate them.",
      );
    } else {
      for (const budget of assetPolicy.budgets) {
        const used = spendInWindow(
          snapshot,
          chain.network,
          chain.asset,
          budget.window,
          nowMs,
        );
        const after = used + amount;
        const limit = BigInt(budget.limit);
        const exceeded = after > limit;
        const remaining = exceeded ? 0n : limit - after;
        budgets.push({
          budgetId: budget.id,
          window: budget.window,
          limit: budget.limit,
          used: used.toString(),
          after: after.toString(),
          remaining: remaining.toString(),
          exceeded,
        });
        if (exceeded) {
          add(
            "budget_limit_exceeded",
            `Budget ${budget.id} would be exceeded: ${after.toString()} > ${budget.limit}.`,
            `budgets.${budget.id}`,
          );
        }
      }
    }
  }

  return {
    index,
    ok: issues.length === 0,
    issues,
    requirement,
    network: chain,
    assetPolicy,
    budgets,
    ...(payTo ? { payTo } : {}),
  };
}

function toCandidateSummary(candidate: CandidateEvaluation): CandidateSummary {
  const chain = candidate.network;
  return {
    index: candidate.index,
    ok: candidate.ok,
    code: candidate.issues[0]?.code ?? "ok",
    message: candidate.issues[0]?.message ?? "ok",
    scheme: candidate.requirement.scheme,
    ...(chain ? { network: chain.network, chainName: chain.name, symbol: chain.symbol } : {}),
    asset: candidate.requirement.asset,
    amount: candidate.requirement.amount,
    ...(chain
      ? {
          amountDecimal: formatAtomicAmount(
            candidate.requirement.amount,
            chain.decimals,
          ),
        }
      : {}),
    payTo: candidate.requirement.payTo,
    maxTimeoutSeconds: candidate.requirement.maxTimeoutSeconds,
    budgets: candidate.budgets,
    issues: candidate.issues,
  };
}

function toSelectedSummary(
  candidate: CandidateEvaluation,
  challenge: PaymentRequired,
): SelectedSummary {
  const chain = candidate.network;
  if (!chain) {
    throw new Error("Internal error: selected candidate has no network.");
  }
  return {
    index: candidate.index,
    network: chain.network,
    networkName: chain.name,
    scheme: candidate.requirement.scheme,
    asset: chain.asset,
    symbol: chain.symbol,
    amount: candidate.requirement.amount,
    amountDecimal: formatAtomicAmount(candidate.requirement.amount, chain.decimals),
    payTo: candidate.payTo ?? candidate.requirement.payTo,
    maxTimeoutSeconds: candidate.requirement.maxTimeoutSeconds,
    ...(challenge.resource ? { resourceUrl: challenge.resource.url } : {}),
    eip712Name: chain.eip712Name,
    eip712Version: chain.eip712Version,
  };
}

function toPaymentSummary(
  payment: PaymentPayload,
  chain: KiteNetwork | undefined,
  verification: PaymentVerification | undefined,
  amountDecimal?: string,
): PaymentSummary {
  const authorization = payment.payload.authorization;
  const derivedAmountDecimal =
    amountDecimal ??
    (chain
      ? formatAtomicAmount(authorization.value, chain.decimals)
      : undefined);
  const signatureValid =
    verification !== undefined &&
    verification.signer !== undefined &&
    !verification.issues.some((issue) => issue.code === "invalid_payment_signature");

  return {
    x402Version: 2,
    payer: authorization.from,
    payTo: authorization.to,
    amount: authorization.value,
    ...(derivedAmountDecimal ? { amountDecimal: derivedAmountDecimal } : {}),
    nonce: authorization.nonce,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
    signatureValid,
    authorizationValid: verification?.ok ?? false,
    ...(verification?.signer ? { signer: verification.signer } : {}),
    ...(verification?.digest ? { eip712Digest: verification.digest } : {}),
  };
}

function dedupeIssues(issues: GuardIssue[]): GuardIssue[] {
  const seen = new Set<string>();
  const result: GuardIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.code}|${issue.field ?? ""}|${issue.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(issue);
    }
  }
  return result;
}
