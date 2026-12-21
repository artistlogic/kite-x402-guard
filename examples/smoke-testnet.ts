import { KITE_NETWORKS, createKiteRpcClient } from "../src/index.js";

const network = KITE_NETWORKS.testnet;
const rpc = createKiteRpcClient(network.rpcUrl);

const [chainId, blockNumber] = await Promise.all([
  rpc.getChainId(),
  rpc.getBlockNumber(),
]);
const report = {
  ok: chainId === network.chainId,
  scope: "live-rpc-smoke",
  network: network.network,
  chainName: network.name,
  rpcUrl: network.rpcUrl,
  expectedChainId: network.chainId,
  chainId,
  blockNumber,
  paymentSent: false,
};
console.log(JSON.stringify(report, null, 2));
if (!report.ok) {
  process.exitCode = 1;
}
