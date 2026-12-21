import { randomBytes } from "node:crypto";
import { Wallet } from "ethers";
import type { PaymentRequired, PaymentRequirement } from "../src/challenge.js";
import { parsePolicy, type GuardPolicy } from "../src/policy.js";
import {
  KITE_NETWORKS,
  type KiteNetwork,
} from "../src/networks.js";
import {
  transferAuthorizationTypedData,
  type PaymentPayload,
} from "../src/payment.js";
import type { KiteRpcClient, RpcLog, RpcReceipt, RpcTransaction } from "../src/rpc.js";
import { EIP3009_TRANSFER_ABI, ERC20_TRANSFER_ABI } from "../src/rpc.js";
import { Interface, Signature } from "ethers";
import type { BaseWallet } from "ethers";

export const TESTNET = KITE_NETWORKS.testnet;
export const FIXED_NOW_MS = Date.parse("2026-12-21T12:00:00.000Z");
export const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW_MS / 1000);
export const DEFAULT_AMOUNT = "1000000000000000"; // 0.001 pieUSD

export function randomHex(bytes: number): string {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

export function makeRequirement(
  amount = DEFAULT_AMOUNT,
  overrides: Partial<PaymentRequirement> = {},
  network: KiteNetwork = TESTNET,
): PaymentRequirement {
  return {
    scheme: "exact",
    network: network.network,
    asset: network.asset,
    amount,
    payTo: Wallet.createRandom().address,
    maxTimeoutSeconds: 300,
    extra: { name: network.eip712Name, version: network.eip712Version },
    ...overrides,
  };
}

export function makeChallenge(
  requirement: PaymentRequirement,
  resourceUrl = "https://api.example.com/v1/weather",
): PaymentRequired {
  return {
    x402Version: 2,
    resource: {
      url: resourceUrl,
      description: "Synthetic test resource",
      mimeType: "application/json",
    },
    accepts: [requirement],
  };
}

export function makePolicyInput(
  payer: string,
  payee: string,
  options: {
    daily?: string;
    monthly?: string;
    maxPerPayment?: string;
    allowedResourceHosts?: string[];
    network?: KiteNetwork;
  } = {},
): Record<string, unknown> {
  const network = options.network ?? TESTNET;
  return {
    version: 1,
    payer,
    allowedPayees: [payee],
    ...(options.allowedResourceHosts
      ? { allowedResourceHosts: options.allowedResourceHosts }
      : { allowedResourceHosts: ["api.example.com"] }),
    limits: {
      [`${network.network}:${network.asset}`]: {
        maxPerPayment: options.maxPerPayment ?? "5000000000000000",
        maxChallengeTimeoutSeconds: 300,
        maxAuthorizationLifetimeSeconds: 300,
        budgets: [
          {
            id: "daily",
            window: "day",
            limit: options.daily ?? "10000000000000000",
          },
          {
            id: "monthly",
            window: "month",
            limit: options.monthly ?? "50000000000000000",
          },
        ],
      },
    },
  };
}

export function makePolicy(
  payer: string,
  payee: string,
  options: {
    daily?: string;
    monthly?: string;
    maxPerPayment?: string;
    allowedResourceHosts?: string[];
    network?: KiteNetwork;
  } = {},
): GuardPolicy {
  return parsePolicy(makePolicyInput(payer, payee, options));
}

export async function signPayment(options: {
  wallet: BaseWallet;
  requirement: PaymentRequirement;
  nowSeconds?: number;
  validAfter?: string;
  validBefore?: string;
  value?: string;
  nonce?: string;
  network?: KiteNetwork;
}): Promise<PaymentPayload> {
  const network = options.network ?? TESTNET;
  const nowSeconds = options.nowSeconds ?? FIXED_NOW_SECONDS;
  const authorization = {
    from: options.wallet.address,
    to: options.requirement.payTo,
    value: options.value ?? options.requirement.amount,
    validAfter: options.validAfter ?? "0",
    validBefore:
      options.validBefore ??
      String(nowSeconds + options.requirement.maxTimeoutSeconds),
    nonce: options.nonce ?? randomHex(32),
  };
  const typedData = transferAuthorizationTypedData(network, authorization);
  const signature = await options.wallet.signTypedData(
    typedData.domain,
    typedData.types,
    typedData.message,
  );
  return {
    x402Version: 2,
    resource: {
      url: "https://api.example.com/v1/weather",
      description: "Synthetic test resource",
      mimeType: "application/json",
    },
    accepted: options.requirement,
    payload: { signature, authorization },
  };
}

export async function makeFixture(options: {
  amount?: string;
  daily?: string;
  monthly?: string;
  maxPerPayment?: string;
  validBefore?: string;
  value?: string;
  wallet?: BaseWallet;
  nowMs?: number;
} = {}): Promise<{
  wallet: BaseWallet;
  challenge: PaymentRequired;
  requirement: PaymentRequirement;
  policy: GuardPolicy;
  policyInput: Record<string, unknown>;
  payment: PaymentPayload;
  nowMs: number;
}> {
  const wallet = options.wallet ?? Wallet.createRandom();
  const requirement = makeRequirement(options.amount ?? DEFAULT_AMOUNT);
  const challenge = makeChallenge(requirement);
  const policyOptions = {
    daily: options.daily,
    monthly: options.monthly,
    maxPerPayment: options.maxPerPayment,
  };
  const policyInput = makePolicyInput(wallet.address, requirement.payTo, policyOptions);
  const policy = parsePolicy(policyInput);
  const nowMs = options.nowMs ?? FIXED_NOW_MS;
  const nowSeconds = Math.floor(nowMs / 1000);
  const payment = await signPayment({
    wallet,
    requirement,
    nowSeconds,
    validBefore: options.validBefore,
    value: options.value,
  });
  return {
    wallet,
    challenge,
    requirement,
    policy,
    policyInput,
    payment,
    nowMs,
  };
}

export interface FakeRpcOptions {
  chainId?: number;
  blockNumber?: number;
  receiptBlockNumber?: number;
  status?: string;
  blockHash?: string;
  canonicalBlockHash?: string;
  txTo?: string;
  txInput?: string;
  logs?: RpcLog[];
  confirmed?: boolean;
}

export async function makeFakeRpc(
  options: {
    payment: PaymentPayload;
    asset: string;
    options?: FakeRpcOptions;
    network?: KiteNetwork;
  },
): Promise<{
  rpc: KiteRpcClient;
  txHash: string;
  tx: RpcTransaction;
  receipt: RpcReceipt;
  txInput: string;
  latestBlock: number;
}> {
  const network = options.network ?? TESTNET;
  const payment = options.payment;
  const authorization = payment.payload.authorization;
  const signature = Signature.from(payment.payload.signature);
  const transferInterface = new Interface(EIP3009_TRANSFER_ABI);
  const erc20Interface = new Interface(ERC20_TRANSFER_ABI);
  const txHash = randomHex(32);
  const blockHash = options.options?.blockHash ?? randomHex(32);
  const txInput =
    options.options?.txInput ??
    transferInterface.encodeFunctionData(
      "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
      [
        authorization.from,
        authorization.to,
        BigInt(authorization.value),
        BigInt(authorization.validAfter),
        BigInt(authorization.validBefore),
        authorization.nonce,
        signature.v,
        signature.r,
        signature.s,
      ],
    );
  const transferLog = erc20Interface.encodeEventLog(
    erc20Interface.getEvent("Transfer")!,
    [authorization.from, authorization.to, BigInt(authorization.value)],
  );
  const receiptBlockNumber = options.options?.receiptBlockNumber ?? 100;
  const latestBlock = options.options?.blockNumber ?? receiptBlockNumber + 2;
  const tx: RpcTransaction = {
    hash: txHash,
    to: options.options?.txTo ?? options.asset,
    input: txInput,
    blockNumber: `0x${receiptBlockNumber.toString(16)}`,
  };
  const receipt: RpcReceipt = {
    transactionHash: txHash,
    status: options.options?.status ?? "0x1",
    blockNumber: `0x${receiptBlockNumber.toString(16)}`,
    blockHash,
    logs:
      options.options?.logs ??
      [
        {
          address: options.asset,
          topics: transferLog.topics,
          data: transferLog.data,
        },
      ],
  };

  const rpc: KiteRpcClient = {
    async getChainId() {
      return options.options?.chainId ?? network.chainId;
    },
    async getBlockNumber() {
      return latestBlock;
    },
    async getTransaction(hash: string) {
      return hash.toLowerCase() === txHash.toLowerCase() ? tx : null;
    },
    async getTransactionReceipt(hash: string) {
      return hash.toLowerCase() === txHash.toLowerCase() ? receipt : null;
    },
    async getBlock(blockNumber: number) {
      if (blockNumber === receiptBlockNumber) {
        return { hash: options.options?.canonicalBlockHash ?? blockHash };
      }
      return null;
    },
  };
  return { rpc, txHash, tx, receipt, txInput, latestBlock };
}
