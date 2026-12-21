import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Wallet } from "ethers";
import {
  KITE_NETWORKS,
  LedgerStore,
  buildLedgerReport,
  checkPayment,
  parsePolicy,
  reservePayment,
  transferAuthorizationTypedData,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirement,
} from "../src/index.js";

const network = KITE_NETWORKS.testnet;
const nowMs = Date.now();
const nowSeconds = Math.floor(nowMs / 1000);
const wallet = Wallet.createRandom();
const payee = Wallet.createRandom().address;
const amount = "1000000000000000"; // 0.001 pieUSD (18 decimals)

const requirement: PaymentRequirement = {
  scheme: "exact",
  network: network.network,
  asset: network.asset,
  amount,
  payTo: payee,
  maxTimeoutSeconds: 300,
  extra: { name: network.eip712Name, version: network.eip712Version },
};
const challenge: PaymentRequired = {
  x402Version: 2,
  resource: {
    url: "https://api.example.com/v1/weather",
    description: "Synthetic demo resource",
    mimeType: "application/json",
  },
  accepts: [requirement],
};

const policyInput = {
  version: 1,
  payer: wallet.address,
  allowedPayees: [payee],
  allowedResourceHosts: ["api.example.com"],
  limits: {
    [`${network.network}:${network.asset}`]: {
      maxPerPayment: "5000000000000000",
      maxChallengeTimeoutSeconds: 300,
      maxAuthorizationLifetimeSeconds: 300,
      budgets: [
        { id: "demo-daily", window: "day", limit: "10000000000000000" },
        { id: "demo-monthly", window: "month", limit: "50000000000000000" },
      ],
    },
  },
};
const policy = parsePolicy(policyInput);

const authorization = {
  from: wallet.address,
  to: payee,
  value: amount,
  validAfter: "0",
  validBefore: String(nowSeconds + 300),
  nonce: `0x${randomBytes(32).toString("hex")}`,
};
const typedData = transferAuthorizationTypedData(network, authorization);
const signature = await wallet.signTypedData(
  typedData.domain,
  typedData.types,
  typedData.message,
);
const payment: PaymentPayload = {
  x402Version: 2,
  resource: challenge.resource,
  accepted: requirement,
  payload: { signature, authorization },
};

const varDirectory = path.join(process.cwd(), "var");
await fs.mkdir(varDirectory, { recursive: true });
const artifactDirectory = await fs.mkdtemp(
  path.join(varDirectory, "kite-x402-guard-demo-"),
);
const ledgerFile = path.join(artifactDirectory, "ledger.jsonl");
const ledger = new LedgerStore(ledgerFile);
await Promise.all([
  fs.writeFile(
    path.join(artifactDirectory, "challenge.json"),
    `${JSON.stringify(challenge, null, 2)}\n`,
    "utf8",
  ),
  fs.writeFile(
    path.join(artifactDirectory, "policy.json"),
    `${JSON.stringify(policyInput, null, 2)}\n`,
    "utf8",
  ),
  fs.writeFile(
    path.join(artifactDirectory, "payment.json"),
    `${JSON.stringify(payment, null, 2)}\n`,
    "utf8",
  ),
]);

console.log("Kite x402 Guard local demo");
console.log(`Network: ${network.name} (${network.network})`);
console.log(`Payer: ${wallet.address}`);
console.log(`Payee: ${payee}`);
console.log(`Amount: 0.001 ${network.symbol}`);
console.log("");

console.log("[1/3] Preflight check (challenge + signed authorization + policy)");
const check = await checkPayment({
  policy,
  challenge,
  payment,
  ledger,
  nowMs,
});
console.log(`  Decision: ${check.ok ? "OK" : "BLOCKED"} (${check.reason})`);
if (check.selected) {
  console.log(
    `  Selected: option ${check.selected.index}, ${check.selected.amountDecimal} ${check.selected.symbol}, ${check.selected.payTo}`,
  );
}
console.log(`  EIP-712 digest: ${check.payment?.eip712Digest ?? "not verified"}`);
console.log(
  `  Signature valid: ${check.payment?.signatureValid ? "yes" : "no"}; authorization valid: ${check.payment?.authorizationValid ? "yes" : "no"}`,
);
console.log(
  `  Budget after payment: ${check.budgets
    ?.map((budget) => `${budget.budgetId}=${budget.after} atomic units (remaining ${budget.remaining})`)
    .join("; ")}`,
);
console.log("");

console.log("[2/3] Reserve the authorization in the append-only ledger");
const reserved = await reservePayment({
  policy,
  challenge,
  payment,
  ledger,
  nowMs,
});
console.log(`  Decision: ${reserved.ok ? "OK" : "BLOCKED"} (${reserved.reason})`);
console.log(`  Ledger written: ${reserved.ledger.written ? "yes" : "no"}`);
if (reserved.ledger.reservationId) {
  console.log(`  Reservation id: ${reserved.ledger.reservationId}`);
}
console.log("");

console.log("[3/3] Ledger report");
const report = await buildLedgerReport(ledger, policy, nowMs);
console.log(
  `  Reservations: ${report.counts.reserved} reserved, ${report.counts.committed} committed, ${report.counts.released} released`,
);
for (const budget of report.budgets?.[0]?.budgets ?? []) {
  console.log(
    `  Budget ${budget.budgetId} (${budget.window}): used ${budget.usedDecimal}, remaining ${budget.remainingDecimal}, limit ${budget.limitDecimal}`,
  );
}
console.log("");
console.log(`Artifacts: ${artifactDirectory}`);
console.log("The demo generated an ephemeral test wallet and signed a test authorization locally.");
console.log("It did not use real funds, call an RPC endpoint, or broadcast a transaction.");
if (!check.ok || !reserved.ok) {
  process.exitCode = 1;
}
