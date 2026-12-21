# 架构与模块职责

## 1. 设计目标

Kite x402 Guard 是一个**买方本地支付前置层**。它位于「Agent 收到 402 报价」和「Agent 发送带 `PAYMENT-SIGNATURE` 的付费请求」之间，并在结算后提供只读链上核验。

设计目标：

1. 对付费卖方提供的 402 数据保持不信任；
2. 只允许符合本地策略的精确金额/收款方/网络/资产；
3. 在 Agent 已经签名之后，仍然能拒绝「签名内容与策略不一致」的载荷；
4. 将已批准但尚未结算的授权计入预算，避免并发请求绕过额度；
5. 结算后再核验链上交易，不把卖方声称的成功当作事实；
6. 没有密钥管理能力：工具本身不签名、不托管、不广播。

非目标：

- 不实现卖方网关、反向代理、HTTP 服务器或 facilitator；
- 不替代钱包、硬件钱包、Passport 会话上限或链上合约账户；
- 不提供跨主机分布式锁或跨设备预算同步；
- 不接收或存储私钥、助记词、API token。

## 2. 信任边界

```mermaid
flowchart TB
  subgraph Untrusted
    M[Merchant / 402 response]
    P[Payment payload<br/>already signed by wallet]
    R[Settlement response<br/>claimed by merchant]
  end

  subgraph Local trusted operator
    C[Challenge parser]
    POL[Policy file]
    W[Wallet/Agent signer<br/>outside this repo]
    G[Guard engine]
    L[(Append-only ledger)]
    CFG[Trusted Kite constants<br/>network + token + RPC]
    CLI[CLI user]
  end

  subgraph Kite chain
    RPC[Kite JSON-RPC]
    TX[Transaction / receipt / logs]
  end

  M --> C
  P --> G
  R --> G
  POL --> G
  C --> G
  G --> L
  CFG --> G
  CLI --> G
  G -->|read-only| RPC --> TX
  W -. signs payload .-> P
```

- 402 报价、`PAYMENT-SIGNATURE`、`PAYMENT-RESPONSE` 都按不可信输入解析。
- Kite 网络参数、canonical 稳定币和 EIP-712 域来自仓库常量。
- 账本由本机操作者控制；它防的是本机 Agent/进程的重复预占和超预算，不是恶意本机管理员。
- RPC 被认为是「可配置的观察者」。工具校验 chain id 和交易内容，但不声称能证明 RPC 永远诚实。

## 3. 模块映射

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| `src/networks.ts` | Kite 主网/测试网、RPC、浏览器、canonical token、金额格式化 | `KITE_NETWORKS`, `resolveKiteNetwork`, `formatAtomicAmount` |
| `src/headers.ts` | base64 头、header 捕获、解码规范性 | `decodeBase64JsonHeader`, `decodeHeaderCapture` |
| `src/challenge.ts` | `PaymentRequired` 形状与逐项解析、报价摘要 | `parsePaymentRequired`, `parseChallengeInput`, `sameRequirement` |
| `src/policy.ts` | 策略 schema 校验、默认值、资源主机白名单 | `parsePolicy`, `findAssetPolicy`, `policyHasBudgets` |
| `src/payment.ts` | `PaymentPayload` 解析、EIP-712 typed data、验签、`PAYMENT-RESPONSE` | `parsePaymentPayload`, `verifyPaymentAuthorization`, `parseSettlementResponse` |
| `src/ledger.ts` | 事件格式、状态折叠、追加写入、目录锁、预算窗口 | `LedgerStore`, `buildLedgerSnapshot`, `spendInWindow` |
| `src/rpc.ts` | 只读 JSON-RPC 客户端、EIP-3009 交易核验 | `createKiteRpcClient`, `verifySettlementTransaction` |
| `src/guard.ts` | 预检/预占/确认/释放/报告编排 | `checkPayment`, `reservePayment`, `confirmSettlement`, `buildLedgerReport` |
| `src/cli.ts` | 命令解析、输入文件、人类可读/JSON 输出 | `runCli` |
| `src/io.ts` | 有界 UTF-8/JSON 文件读取 | `readUtf8File`, `readJsonFile` |
| `src/errors.ts` | 错误类型层级 | `InputError`, `ChallengeError`, `PaymentError`, `LedgerError`, `RpcError` |

## 4. 一次 `check` 的决策流程

`checkPayment` 本身不写账本。流程：

1. **解析挑战**（CLI 或调用方先行）：`parseChallengeInput` → `parsePaymentRequired`；每个 `accepts` 项保留自己的 `scheme/network/asset/amount/payTo/maxTimeoutSeconds/extra`。
2. **读取账本快照**（若提供）：`LedgerStore.readSnapshot`。
3. **逐个评估候选支付项**：
   - `scheme` 必须为 `exact`；
   - `network` 必须精确等于 `eip155:2366` 或 `eip155:2368`；
   - `asset` 必须是该网络固定的 canonical 稳定币；
   - 策略中必须有对应 `limits` 条目；
   - `payTo` 必须是非零 EVM 地址，并在 `allowedPayees` 中；
   - `extra.name/version` 必须与固定的 token EIP-712 域一致；
   - 若配置了 `allowedResourceHosts`，`resource.url` 的 hostname 必须在白名单中；
   - challenge 的 `maxTimeoutSeconds` 不得超过策略上限；
   - 单笔金额不得超过 `maxPerPayment`；
   - 每个预算窗口的 `used + amount` 不得超过 `limit`；
   - 若策略含预算但没有账本，产生 `ledger_required`。
4. **选择**：
   - 没有签名时，选第一个通过所有策略检查的 `accepts` 项；
   - 有签名时，`payment.accepted` 必须逐字段匹配某个 402 选项；即使另一个选项更便宜，也不能绑定到策略未批准的选项；
   - 有签名时，再运行付款验签和授权检查，并检查授权 key 是否已出现。
5. **输出决策**：`ok`、稳定的 `reason`、问题列表、选中项、候选摘要、付款摘要、预算状态。

`reason` 始终是第一个决定性错误码；`issues` 保留更完整的上下文，`candidates` 保留每个报价项的结果，便于 Agent 选择重试或人工介入。

### 金额选择

使用 `accepts` 中首个策略合规选项有助于确定性；但 Agent 可以在签名后调用 `check`/`reserve`，此时必须让签名使用的选项通过策略。这样可避免「报价显示 0.001，但签名批准了另一个 0.05 选项」的 confused-deputy 问题。

### 策略检查是本地配置

`parsePolicy` 对未知字段、重复预算 ID、空收款方列表、错误网络资产、带 scheme/端口的 host 都直接拒绝，避免拼写错误导致安全设置被静默忽略。

## 5. EIP-712 与 EIP-3009 检查

Kite x402 的 `exact` 付款使用 EIP-3009 授权，客户端对以下 typed data 签名：

```text
domain: {
  name:              Kite 网络固定 token 名,
  version:           Kite 网络固定 token EIP-712 version,
  chainId:           2366 或 2368,
  verifyingContract: Kite 网络固定 token 地址
}
primaryType: TransferWithAuthorization
message: {
  from: address,
  to: address,
  value: uint256,
  validAfter: uint256,
  validBefore: uint256,
  nonce: bytes32
}
```

`src/payment.ts` 中：

- 域**只**取 `KiteNetwork` 常量；卖方提供的 `accepts[].extra.name/version` 只用于一致性比较。
- `verifyTypedData` 恢复 signer，并要求 signer 等于 `authorization.from`，同时 `from` 等于策略的 `payer`。
- 验证 `authorization.value == payment.accepted.amount`，`authorization.to == payment.accepted.payTo`。
- 验证网络、资产、EIP-712 域一致。
- 验证 `validAfter` 不晚于 `now + clockSkew`，`validBefore` 晚于 `now` 且不超出 `min(challenge.maxTimeoutSeconds, policy.maxAuthorizationLifetimeSeconds) + clockSkew`。
- 拒绝 high-s 和非 27/28 recovery id 的签名。

由于 EIP-3009 的 `authorization` 是链上结算的直接依据，guard 不相信 `payment.accepted` 中任何没有和已签名数据对上的字段。

## 6. 账本模型

### 事件类型

追加式 JSONL，逐行一个事件：

| 事件 | 关键字段 | 含义 |
| --- | --- | --- |
| `reserve` | `id`, `key`, `at`, `network`, `asset`, `payer`, `payTo`, `amount`, `nonce`, `validAfter`, `validBefore`, `signature`, `digest` | 一笔授权被策略批准并占用预算 |
| `commit` | `reservationId`, `txHash`, `blockNumber`, `confirmations` | 经 RPC 核验后结算成功 |
| `release` | `reservationId`, `reason` | 未结算预占被明确释放 |

`key = authorizationKey(network, asset, payer, nonce)`。同一 key 在账本中只允许出现一次 reserve；之后复用会返回 `authorization_already_*`。

### 状态机

```mermaid
stateDiagram-v2
  [*] --> reserved: reserve
  reserved --> committed: confirm (verified)
  reserved --> released: release
  committed --> [*]
  released --> [*]
```

- `committed` 和 `released` 都是终态。
- `buildLedgerSnapshot` 会拒绝重复事件 ID、重复授权 key、对不存在预占的 commit/release，以及对已终止预占的再次状态迁移。
- 账本损坏（非 JSON、字段非法、状态非法）会抛 `LedgerError`，不会静默跳过。

### 预算窗口

- `day`：UTC 当日 00:00 到操作时刻；
- `month`：UTC 当月 1 日 00:00 到操作时刻；
- 计入：状态为 `reserved` 或 `committed` 的预占；
- 不计入：`released`；
- 时间依据：**预占时间 `at`**，不是确认时间。这样跨日/跨月确认不会改变归属。

预算窗口函数在 `src/ledger.ts` 的 `windowStart` 与 `spendInWindow`。时间使用 UTC，避免本地时区差异。

## 7. 并发与持久化

`LedgerStore.mutate` 执行：

1. 创建目录锁 `ledger.jsonl.lock/`（`mkdir` 原子失败）；
2. 持有锁读取账本快照；
3. 回调中运行检查/核验；
4. 通过 `fs.open(..., "a")` 写入一行，调用 `fsync`；
5. 在 `finally` 中删除锁目录。

锁默认 5 秒获取超时，60 秒视为 stale。`check` 只读、不加锁；`reserve`、`release`、`confirm` 写操作加锁。`confirm` 在慢速 RPC 核验阶段不持锁，写回时重新读取快照并检查状态，避免长时间锁住账本。

注意：`mutate` 不是数据库事务。若回调先 append 再抛错，事件会留在文件中。当前实现只在回调末尾 append 一次，避免半提交状态。

## 8. Kite 链上核验

`verifySettlementTransaction` 需要以下证据：

1. `eth_chainId` 与预占网络一致；
2. 交易存在；receipt 存在且 `status == 0x1`；
3. 交易和 receipt 的哈希都是查询的 tx hash；
4. receipt 区块号与交易区块号一致；
5. `latest - receiptBlock + 1 >= minConfirmations`；
6. 在 receipt 高度重新读取区块，hash 与 receipt 的 blockHash 一致（canonical）；
7. 交易 `to` 是 canonical Kite 稳定币；
8. calldata 能解析为 EIP-3009 `transferWithAuthorization` 重载之一；
9. calldata 中的 from/to/value/validAfter/validBefore/nonce 与账本预占一致；
10. calldata 中携带的签名等于预占时保存在账本中的签名；
11. receipt 中存在同一 token、from、to、value 的 Transfer 事件；
12. 只有在上述检查全部通过后，才追加 `commit`。

因此，`confirm` 不是「看到 txHash 就核销」，而是把预占、calldata、签名和事件日志绑定起来。

## 9. 错误和退出码

- `InputError`：本地参数、文件、策略、RPC URL 无效；CLI 退出码 2。
- `ChallengeError` / `PaymentError`：不可信协议数据不合法；`check`/`reserve` 返回拒绝报告，退出码 1。
- `LedgerError`：账本损坏、不可读/写、锁问题；退出码 2。
- `RpcError`：RPC 不可达/响应错误；在确认流程中转成拒绝报告，`rpc-check` 中退出码 1。

稳定 reason code 列表见 [POLICY.md](POLICY.md#4-错误码)。

## 10. 为什么是 CLI 而不是服务

本项目当前版本的用户是 Agent 的操作者/运行环境。CLI 有以下优势：

- 不需要监听端口或暴露新的网络攻击面；
- 天然运行在 Agent 所在的同一主机，更容易与本地 Agent 进程共享账本路径；
- 每个动作都有明确的文件输入和 JSON 输出，便于测试与审计；
- 没有密钥管理组件，可以先在低额度场景采用。

当前版本不提供 HTTP sidecar；如果增加，可在 `src/guard.ts` 的纯编排函数之上加薄层，而不改变验签、策略、账本和 RPC 核验逻辑。

## 11. 扩展点

- **签名方案**：当前验签分支只接受 EIP-3009 EOA 签名；可在 `payment.ts` 增加 ERC-1271/EIP-6492 分支，但必须同样绑定到固定域。
- **支付方案**：Permit2/`upto`/批量结算需要独立的支付载荷和链上验证路径；在实现之前必须显式拒绝。
- **存储**：`LedgerStore` 的方法边界清晰，可替换为 SQLite 或共享事务存储；无论实现如何，预算和 nonce 检查都必须在同一原子操作内。
- **链**：目前固定 Kite Mainnet/Testnet，避免「任意 EVM 网络」带来的资产域混淆。新增网络必须补上 canonical token、EIP-712 域、RPC 和测试。
- **指标/告警**：可在 CLI 输出之上采集 JSON，但不应把工具结果当作卖方可用性 SLA。
