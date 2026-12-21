import { Interface, Signature } from "ethers";
import { InputError, RpcError } from "./errors.js";
import { isCanonicalUint256Decimal, isRecord, sameAddress } from "./validation.js";
import { resolveKiteNetwork } from "./networks.js";

export const EIP3009_TRANSFER_ABI = [
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,bytes signature)",
] as const;

export const ERC20_TRANSFER_ABI = [
  "event Transfer(address indexed from,address indexed to,uint256 value)",
] as const;

const eip3009Interface = new Interface(EIP3009_TRANSFER_ABI);
const erc20Interface = new Interface(ERC20_TRANSFER_ABI);

export interface RpcLog {
  address: string;
  topics: string[];
  data: string;
}

export interface RpcTransaction {
  hash: string;
  to: string | null;
  input: string;
  blockNumber: string | null;
}

export interface RpcReceipt {
  transactionHash: string;
  status: string;
  blockNumber: string;
  blockHash: string;
  logs: RpcLog[];
}

export interface RpcBlock {
  hash: string;
}

export interface KiteRpcClient {
  getChainId(): Promise<number>;
  getBlockNumber(): Promise<number>;
  getTransaction(hash: string): Promise<RpcTransaction | null>;
  getTransactionReceipt(hash: string): Promise<RpcReceipt | null>;
  getBlock(blockNumber: number): Promise<RpcBlock | null>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface KiteRpcClientOptions {
  fetcher?: FetchLike;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

/**
 * Minimal read-only JSON-RPC client. It intentionally exposes only the
 * handful of methods needed to reconcile a settlement and never signs or
 * submits a transaction.
 */
export function createKiteRpcClient(
  rpcUrl: string,
  options: KiteRpcClientOptions = {},
): KiteRpcClient {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rpcUrl);
  } catch {
    throw new InputError("invalid_rpc_url", "Kite RPC URL must be an absolute URL.");
  }
  if (
    (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.hash
  ) {
    throw new InputError(
      "invalid_rpc_url",
      "Kite RPC URL must be HTTP(S), without credentials or a fragment.",
    );
  }

  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxResponseBytes = options.maxResponseBytes ?? 2 * 1024 * 1024;
  let requestId = 0;

  async function call(method: string, params: unknown[]): Promise<unknown> {
    requestId += 1;
    let response: Response;
    try {
      response = await fetcher(parsedUrl.href, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: requestId,
          method,
          params,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new RpcError(
        "rpc_unavailable",
        `Kite RPC ${parsedUrl.host} could not be reached for ${method}: ${(error as Error).message}`,
      );
    }

    if (!response.ok) {
      throw new RpcError(
        "rpc_http_error",
        `Kite RPC ${method} returned HTTP ${response.status}.`,
      );
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new RpcError(
        "rpc_unavailable",
        `Kite RPC ${method} response could not be read: ${(error as Error).message}`,
      );
    }
    if (Buffer.byteLength(text, "utf8") > maxResponseBytes) {
      throw new RpcError(
        "rpc_response_too_large",
        `Kite RPC ${method} response exceeded ${maxResponseBytes} bytes.`,
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      throw new RpcError("rpc_invalid_response", `Kite RPC ${method} returned invalid JSON.`);
    }
    if (!isRecord(payload)) {
      throw new RpcError("rpc_invalid_response", `Kite RPC ${method} returned a non-object JSON-RPC response.`);
    }
    if (payload.error !== undefined) {
      const message =
        isRecord(payload.error) && typeof payload.error.message === "string"
          ? payload.error.message
          : "unknown JSON-RPC error";
      throw new RpcError("rpc_error", `Kite RPC ${method} failed: ${message}`);
    }
    if (!("result" in payload)) {
      throw new RpcError("rpc_invalid_response", `Kite RPC ${method} returned no result.`);
    }
    return payload.result;
  }

  return {
    async getChainId(): Promise<number> {
      return parseHexQuantity(await call("eth_chainId", []), "eth_chainId");
    },
    async getBlockNumber(): Promise<number> {
      return parseHexQuantity(await call("eth_blockNumber", []), "eth_blockNumber");
    },
    async getTransaction(hash: string): Promise<RpcTransaction | null> {
      const result = await call("eth_getTransactionByHash", [hash]);
      if (result === null) {
        return null;
      }
      if (
        !isRecord(result) ||
        typeof result.hash !== "string" ||
        (result.to !== null && typeof result.to !== "string") ||
        typeof result.input !== "string" ||
        (result.blockNumber !== null && typeof result.blockNumber !== "string")
      ) {
        throw new RpcError("rpc_invalid_response", "Kite RPC returned a malformed transaction.");
      }
      return {
        hash: result.hash,
        to: result.to,
        input: result.input,
        blockNumber: result.blockNumber,
      };
    },
    async getTransactionReceipt(hash: string): Promise<RpcReceipt | null> {
      const result = await call("eth_getTransactionReceipt", [hash]);
      if (result === null) {
        return null;
      }
      if (
        !isRecord(result) ||
        typeof result.transactionHash !== "string" ||
        typeof result.status !== "string" ||
        typeof result.blockNumber !== "string" ||
        typeof result.blockHash !== "string" ||
        !Array.isArray(result.logs)
      ) {
        throw new RpcError("rpc_invalid_response", "Kite RPC returned a malformed transaction receipt.");
      }
      const logs: RpcLog[] = [];
      for (const log of result.logs) {
        if (
          !isRecord(log) ||
          typeof log.address !== "string" ||
          !Array.isArray(log.topics) ||
          log.topics.some((topic) => typeof topic !== "string") ||
          typeof log.data !== "string"
        ) {
          throw new RpcError("rpc_invalid_response", "Kite RPC returned a malformed receipt log.");
        }
        logs.push({
          address: log.address,
          topics: log.topics as string[],
          data: log.data,
        });
      }
      return {
        transactionHash: result.transactionHash,
        status: result.status,
        blockNumber: result.blockNumber,
        blockHash: result.blockHash,
        logs,
      };
    },
    async getBlock(blockNumber: number): Promise<RpcBlock | null> {
      if (!Number.isSafeInteger(blockNumber) || blockNumber < 0) {
        throw new InputError("invalid_block_number", "Block number must be a non-negative safe integer.");
      }
      const result = await call("eth_getBlockByNumber", [`0x${blockNumber.toString(16)}`, false]);
      if (result === null) {
        return null;
      }
      if (!isRecord(result) || typeof result.hash !== "string") {
        throw new RpcError("rpc_invalid_response", "Kite RPC returned a malformed block.");
      }
      return { hash: result.hash };
    },
  };
}

export interface SettlementReservation {
  network: string;
  asset: string;
  payer: string;
  payTo: string;
  amount: string;
  nonce: string;
  validAfter: string;
  validBefore: string;
  signature: string;
}

export interface VerifySettlementOptions {
  rpc: KiteRpcClient;
  reservation: SettlementReservation;
  txHash: string;
  minConfirmations: number;
}

export interface SettlementVerification {
  ok: boolean;
  reason: string;
  message: string;
  txHash: string;
  minConfirmations: number;
  network?: string;
  chainId?: number;
  blockNumber?: number;
  blockHash?: string;
  latestBlockNumber?: number;
  confirmations?: number;
  asset?: string;
  payer?: string;
  payTo?: string;
  amount?: string;
  nonce?: string;
  canonicalBlock: boolean;
  signatureMatched: boolean;
  transferLogMatched: boolean;
}

/**
 * Confirm that a Kite transaction contains the exact EIP-3009 authorization
 * reserved by this guard. The check requires a direct call to the known token
 * contract, the approved signature, a matching Transfer event, a successful
 * receipt, a canonical block, and the requested confirmation depth.
 */
export async function verifySettlementTransaction(
  options: VerifySettlementOptions,
): Promise<SettlementVerification> {
  const { rpc, reservation, txHash, minConfirmations } = options;
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new InputError("invalid_tx_hash", "Transaction hash must be a 32-byte 0x-prefixed hex string.");
  }
  if (!Number.isSafeInteger(minConfirmations) || minConfirmations < 1) {
    throw new InputError("invalid_min_confirmations", "minConfirmations must be a positive integer.");
  }

  const initialFailure = (reason: string, message: string): SettlementVerification => ({
    ok: false,
    reason,
    message,
    txHash,
    minConfirmations,
    canonicalBlock: false,
    signatureMatched: false,
    transferLogMatched: false,
  });

  const network = resolveKiteNetwork(reservation.network);
  if (!network || reservation.network !== network.network) {
    return initialFailure("unsupported_network", "Reservation does not name a supported Kite network.");
  }
  if (reservation.asset.toLowerCase() !== network.assetLower) {
    return initialFailure("unsupported_asset", "Reservation asset is not the canonical Kite stablecoin.");
  }
  if (
    !isCanonicalUint256Decimal(reservation.amount) ||
    !isCanonicalUint256Decimal(reservation.validAfter) ||
    !isCanonicalUint256Decimal(reservation.validBefore)
  ) {
    return initialFailure("invalid_reservation", "Reservation contains a malformed token amount or validity bound.");
  }

  let reservedSignature: Signature;
  try {
    reservedSignature = Signature.from(reservation.signature);
  } catch {
    return initialFailure("invalid_reservation", "Reservation signature is not a valid secp256k1 signature.");
  }

  const report: SettlementVerification = {
    ok: false,
    reason: "unverified",
    message: "",
    txHash,
    minConfirmations,
    network: network.network,
    asset: network.asset,
    canonicalBlock: false,
    signatureMatched: false,
    transferLogMatched: false,
  };
  const fail = (reason: string, message: string): SettlementVerification => {
    report.reason = reason;
    report.message = message;
    return report;
  };

  let chainId: number;
  let latestBlockNumber: number;
  let transaction: RpcTransaction | null;
  let receipt: RpcReceipt | null;
  try {
    [chainId, latestBlockNumber, transaction, receipt] = await Promise.all([
      rpc.getChainId(),
      rpc.getBlockNumber(),
      rpc.getTransaction(txHash),
      rpc.getTransactionReceipt(txHash),
    ]);
  } catch (error) {
    return fail("rpc_unavailable", (error as Error).message);
  }

  report.chainId = chainId;
  report.latestBlockNumber = latestBlockNumber;
  if (chainId !== network.chainId) {
    return fail(
      "chain_id_mismatch",
      `RPC chain id ${chainId} does not match the reserved network ${network.chainId}.`,
    );
  }
  if (transaction === null) {
    return fail("transaction_not_found", "The settlement transaction was not found.");
  }
  if (receipt === null) {
    return fail("transaction_pending", "The settlement transaction has no receipt yet.");
  }
  if (!sameHex(transaction.hash, txHash)) {
    return fail("transaction_hash_mismatch", "RPC returned a transaction with a different hash.");
  }
  if (!sameHex(receipt.transactionHash, txHash)) {
    return fail("transaction_hash_mismatch", "RPC returned a receipt for a different transaction.");
  }
  if (receipt.status !== "0x1") {
    return fail(
      receipt.status === "0x0" ? "transaction_reverted" : "transaction_status_invalid",
      `Transaction status is ${receipt.status}, not 0x1.`,
    );
  }

  let receiptBlock: number;
  try {
    receiptBlock = parseHexQuantity(receipt.blockNumber, "receipt.blockNumber");
  } catch (error) {
    return fail("rpc_invalid_response", (error as Error).message);
  }
  if (transaction.blockNumber !== null) {
    let transactionBlock: number;
    try {
      transactionBlock = parseHexQuantity(transaction.blockNumber, "transaction.blockNumber");
    } catch (error) {
      return fail("rpc_invalid_response", (error as Error).message);
    }
    if (transactionBlock !== receiptBlock) {
      return fail("transaction_block_mismatch", "Transaction and receipt disagree on the block number.");
    }
  }

  const confirmations = latestBlockNumber - receiptBlock + 1;
  report.blockNumber = receiptBlock;
  report.blockHash = receipt.blockHash;
  report.confirmations = confirmations;
  if (confirmations < minConfirmations) {
    return fail(
      "confirmations_insufficient",
      `Transaction has ${confirmations} confirmation(s); ${minConfirmations} required.`,
    );
  }

  let canonicalBlock: RpcBlock | null;
  try {
    canonicalBlock = await rpc.getBlock(receiptBlock);
  } catch (error) {
    return fail("rpc_unavailable", (error as Error).message);
  }
  if (
    canonicalBlock === null ||
    !sameHex(canonicalBlock.hash, receipt.blockHash)
  ) {
    return fail(
      "block_mismatch",
      "The receipt block hash is not the canonical block at that height.",
    );
  }
  report.canonicalBlock = true;

  if (transaction.to === null || !sameAddress(transaction.to, network.asset)) {
    return fail(
      "transaction_target_mismatch",
      `Transaction target is not the ${network.symbol} token contract.`,
    );
  }

  let parsedTransaction;
  try {
    parsedTransaction = eip3009Interface.parseTransaction({ data: transaction.input });
  } catch {
    parsedTransaction = null;
  }
  if (!parsedTransaction || parsedTransaction.name !== "transferWithAuthorization") {
    return fail(
      "transfer_call_mismatch",
      "Transaction calldata is not an EIP-3009 transferWithAuthorization call.",
    );
  }

  const args = parsedTransaction.args;
  const from = String(args[0]);
  const to = String(args[1]);
  const value = BigInt(String(args[2]));
  const validAfter = BigInt(String(args[3]));
  const validBefore = BigInt(String(args[4]));
  const nonce = String(args[5]);

  report.payer = from;
  report.payTo = to;
  report.amount = value.toString();
  report.nonce = nonce;

  if (
    value !== BigInt(reservation.amount) ||
    BigInt(reservation.validAfter) !== validAfter ||
    BigInt(reservation.validBefore) !== validBefore ||
    nonce.toLowerCase() !== reservation.nonce.toLowerCase() ||
    !sameAddress(from, reservation.payer) ||
    !sameAddress(to, reservation.payTo)
  ) {
    return fail(
      "authorization_mismatch",
      "On-chain authorization does not match the reserved payer, payee, amount, validity window, or nonce.",
    );
  }

  let signatureMatched = false;
  const inputs = parsedTransaction.fragment.inputs;
  if (inputs.length === 9) {
    signatureMatched =
      parsedTransaction.args[6].toString() === reservedSignature.v.toString() &&
      String(parsedTransaction.args[7]).toLowerCase() === reservedSignature.r.toLowerCase() &&
      String(parsedTransaction.args[8]).toLowerCase() === reservedSignature.s.toLowerCase();
  } else if (inputs.length === 7) {
    signatureMatched =
      typeof parsedTransaction.args[6] === "string" &&
      parsedTransaction.args[6].toLowerCase() === reservation.signature.toLowerCase();
  }
  report.signatureMatched = signatureMatched;
  if (!signatureMatched) {
    return fail(
      "settlement_signature_mismatch",
      "Settlement calldata does not carry the reserved EIP-3009 signature.",
    );
  }

  let transferLogMatched = false;
  for (const log of receipt.logs) {
    if (!sameAddress(log.address, network.asset)) {
      continue;
    }
    let parsedLog;
    try {
      parsedLog = erc20Interface.parseLog({ topics: log.topics, data: log.data });
    } catch {
      continue;
    }
    if (!parsedLog || parsedLog.name !== "Transfer") {
      continue;
    }
    if (
      sameAddress(String(parsedLog.args[0]), reservation.payer) &&
      sameAddress(String(parsedLog.args[1]), reservation.payTo) &&
      BigInt(String(parsedLog.args[2])) === value
    ) {
      transferLogMatched = true;
      break;
    }
  }
  report.transferLogMatched = transferLogMatched;
  if (!transferLogMatched) {
    return fail(
      "transfer_log_missing",
      "Receipt has no matching token Transfer event from payer to payee.",
    );
  }

  report.ok = true;
  report.reason = "settled";
  report.message = `Settlement verified with ${confirmations} confirmation(s) on ${network.name}.`;
  return report;
}

function parseHexQuantity(value: unknown, label: string): number {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)) {
    throw new RpcError("rpc_invalid_response", `${label} is not a canonical hex quantity.`);
  }
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RpcError("rpc_invalid_response", `${label} exceeds the safe integer range.`);
  }
  return Number(parsed);
}

function sameHex(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
