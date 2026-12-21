# CLI 参考

入口：

```bash
node dist/cli.js <command> [options]
```

开发时可使用：

```bash
npm run guard -- <command> [options]
```

所有命令支持 `--help`。`--version` 打印包版本；顶层 `--help` 打印命令总览。

## 通用约定

- 选项名使用小写 kebab-case；布尔选项 `--json` 不需要值。
- 所有文件路径相对于当前工作目录解析。
- 输入文件上限 1 MiB；EIP-712 / x402 header 上限 64 KiB（base64 字符数）。
- 所有命令默认输出人类可读文本；加 `--json` 输出单个 JSON 文档。
- 命令行不加载 `.env`。请使用显式参数；`.env.example` 只是 shell 示例。
- 工具不会从网络获取 402 报价、签名授权或发送请求；`confirm` 和 `rpc-check` 只做只读 RPC 调用。
- 所有 `PAYMENT-SIGNATURE`/`PAYMENT-RESPONSE` 预期按 x402 v2 的 base64 JSON header 编码。

### 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 检查通过、预占/释放/确认完成，或只读检查成功 |
| `1` | 策略拒绝、协议验证失败、链上验证失败、或预占状态阻止操作 |
| `2` | 参数/用法错误、策略文件错误、输入文件不可读、账本损坏/加锁失败、RPC URL 错误 |

`check`/`reserve` 的 `ok: false` 和 `confirm` 的 `ok: false` 都是正常报告，退出码为 1；不要把退出码 1 当作「程序崩溃」。

## 输入捕获格式

### Challenge

`--challenge <file>` 接受三种形式：

1. **已解码的 x402 v2 `PaymentRequired` JSON**：

   ```json
   {
     "x402Version": 2,
     "resource": { "url": "https://api.example.com/v1/weather" },
     "accepts": [
       {
         "scheme": "exact",
         "network": "eip155:2368",
         "asset": "0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A",
         "amount": "1000000000000000",
         "payTo": "0x2222222222222222222222222222222222222222",
         "maxTimeoutSeconds": 300,
         "extra": { "name": "pieUSD", "version": "1" }
       }
     ]
   }
   ```

2. **原始 base64 `PAYMENT-REQUIRED` 头值**（文件内容就是 base64，不含其他文本）。

3. **HTTP 抓包 JSON**：

   ```json
   {
     "status": 402,
     "headers": {
       "PAYMENT-REQUIRED": "<base64>"
     }
   }
   ```

   抓包时必须是 HTTP 402；否则返回 `unexpected_status`。header 名大小写不敏感，`headers` 可以是对象或 `[name, value]` 数组。

### Payment

`--payment <file>` 接受：

1. 已解码的 x402 v2 `PaymentPayload` JSON；
2. 原始 base64 `PAYMENT-SIGNATURE` 头；
3. 带 `headers` 的抓包 JSON（如 `{ "headers": { "PAYMENT-SIGNATURE": "..." } }`）。

`PaymentPayload` 结构：

```json
{
  "x402Version": 2,
  "resource": { "url": "https://api.example.com/v1/weather" },
  "accepted": { "...": "与 402 报价中某一个 accepts 项一致" },
  "payload": {
    "signature": "0x<65 字节签名>",
    "authorization": {
      "from": "0x...",
      "to": "0x...",
      "value": "1000000000000000",
      "validAfter": "0",
      "validBefore": "1766318400",
      "nonce": "0x<32 字节>"
    }
  }
}
```

当前只接受 EIP-3009 的 `authorization` 载荷；`permit2Authorization` 会返回 `unsupported_payment_payload`。

### Settlement response

`--response <file>` 接受：

1. 已解码的结算响应 JSON；
2. 原始 base64 `PAYMENT-RESPONSE` 头；
3. 带 `headers` 的抓包 JSON。

最小成功响应的已解码形式：

```json
{
  "success": true,
  "transaction": "0x<32 字节交易哈希>",
  "network": "eip155:2368",
  "payer": "0x...",
  "amount": "1000000000000000"
}
```

`payer`、`amount` 可选；若提供，必须与账本中的付款方/金额一致。`success` 必须为 `true`。`transaction` 必须是 32 字节哈希。

## `inspect`

```bash
node dist/cli.js inspect --challenge <file> [--json]
```

- 解码挑战，列出选项、网络、canonical 资产识别结果、金额、收款方、超时和 EIP-712 域名。
- 不应用策略，不验签，不读写账本。
- 不支持的选项（例如非 Kite 网络）仍会列在摘要中，但标记 `supportedKiteAsset: false`。
- 无效捕获返回退出码 1；文件/参数错误返回 2。

## `check`

```bash
node dist/cli.js check \
  --challenge <file> \
  --policy <file> \
  [--payment <file>] \
  [--ledger <file>] \
  [--json]
```

- 不传 `--payment` 时：只判断是否至少有一个策略合规选项。结果会带警告，说明没有运行签名、有效期和重放检查。
- 传 `--payment` 时：要求 `payment.accepted` 精确匹配某个挑战选项，并运行完整验签/有效期/防重放检查。
- 如果策略定义了预算，`--ledger` 是必需的；否则 CLI 在检查前返回输入错误 `missing_ledger`。
- `check` 不写入账本，因此并发 `check` 可能读取同一快照；写入前必须通过 `reserve`。

JSON 报告的主要字段：

| 字段 | 含义 |
| --- | --- |
| `ok` | 是否全部通过 |
| `scope` | `payer-preflight` |
| `reason` | 成功为 `ok`，否则为第一个拒绝原因 |
| `message` | 人类可读说明 |
| `issues` | 完整问题列表，含 `code`、`message`、可选 `field`/`index` |
| `selectedIndex` / `selected` | 选中的挑战项及金额、网络、EIP-712 域等 |
| `payment` | 付款摘要：`payer`、`payTo`、`amount`、`signatureValid`、`authorizationValid`、`signer`、`eip712Digest` |
| `budgets` | 应用本次金额后各预算窗口的状态 |
| `candidates` | 每个报价项的通过/拒绝摘要 |
| `warnings` | 没有签名、没有账本等边界提示 |
| `paymentSent` | 始终为 `false`；本工具不发送付款 |

## `reserve`

```bash
node dist/cli.js reserve \
  --challenge <file> \
  --policy <file> \
  --payment <file> \
  --ledger <file> \
  [--json]
```

- 必须提供签名后的 payment；无条件需要 `--ledger`。
- 在账本目录锁内重新执行 `check` 级别的全部检查，通过后追加一条 `reserve` 事件。
- 成功时输出 `ledger.written: true` 和 `ledger.reservationId`。
- 如果同一授权 key 已经 reserved/committed/released，写入失败并返回对应 reason。错误重试不会重复占用预算。
- 不发送付款请求。Agent 需要在本命令成功后再发送带 `PAYMENT-SIGNATURE` 的请求。

## `confirm`

```bash
node dist/cli.js confirm \
  --ledger <file> \
  --id <reservation-id> \
  (--tx <hash> | --response <file>) \
  [--min-confirmations <n>] \
  [--rpc-url <url>] \
  [--json]
```

- `--min-confirmations` 默认 `1`，必须为正整数。
- 不传 `--rpc-url` 时，根据预占网络的固定 RPC 构建只读客户端：Mainnet `https://rpc.gokite.ai/`，Testnet `https://rpc-testnet.gokite.ai/`。
- 传入 `--rpc-url` 时仍会校验 `eth_chainId`，不匹配会拒绝。请只使用可信 RPC。
- 若同时给出 `--tx` 和 `--response`，两者交易哈希必须一致。
- 只有验证全部通过才追加 `commit`。失败时预占保持 `reserved`，便于稍后重试；如果确认不会结算，必须显式 `release`。
- 对已经 `committed` 的预占再次执行 `confirm` 返回 `reservation_already_settled`，不会产生第二次核销。

核验内容和限制见 [ARCHITECTURE.md](ARCHITECTURE.md#8-kite-链上核验)。

## `release`

```bash
node dist/cli.js release \
  --ledger <file> \
  --id <reservation-id> \
  --reason "<text>" \
  [--json]
```

- 只能释放 `reserved` 状态；已 `committed` 会拒绝，已 `released` 视为幂等成功并标记 `alreadyReleased: true`。
- `--reason` 必填，最长 500 字符。
- 释放**不会**撤销已签名授权，也不会撤销可能已经发生的链上转账；释放后应使用新的 nonce。
- 释放后同一 authorization key 不能再被 `reserve`，这是有意的安全选择。

## `report`

```bash
node dist/cli.js report --ledger <file> [--policy <file>] [--json]
```

- 汇总事件数、reserved/committed/released 数量。
- 按网络/资产聚合 active、committed、released 原子金额和可读金额。
- 提供 `--policy` 时，按当前 UTC 日/月展示每个预算的 limit、used、remaining。
- 报告不会修改账本。

## `rpc-check`

```bash
node dist/cli.js rpc-check \
  --network <mainnet|testnet|eip155:2366|eip155:2368|chain-id> \
  [--rpc-url <url>] \
  [--json]
```

- 只读调用 `eth_chainId` 与 `eth_blockNumber`。
- 返回的 `chainId` 必须匹配请求网络；不匹配时 `ok: false`，退出码 1。
- 这是连接性/网络校验，不是卖方可用性、facilitator 能力或支付成功证明。

## 常见拒绝原因对照

完整列表见 [POLICY.md](POLICY.md#4-错误码)。常见：

| reason | 含义 |
| --- | --- |
| `unsupported_x402_version` | 不是 x402 v2 |
| `unsupported_scheme` | 不是 `exact` |
| `unsupported_network` | 不是 Kite Mainnet/Testnet |
| `unsupported_asset` | 不是对应网络的 canonical Kite 稳定币 |
| `payee_not_allowed` | 收款方不在白名单 |
| `per_payment_limit_exceeded` | 超过单笔上限 |
| `budget_limit_exceeded` | 超过日/月预算 |
| `invalid_payment_signature` | 签名恢复/格式/签名者错误 |
| `payment_expired` | `validBefore` 已过期 |
| `payment_not_yet_valid` | `validAfter` 尚未到达 |
| `authorization_already_*` | 同一授权 key 已存在 |
| `ledger_required` | 策略含预算但没有账本 |
| `chain_id_mismatch` | RPC 不是预占的 Kite 网络 |
| `confirmations_insufficient` | 确认数不足 |

## 文件与状态位置

- 账本文件由 `--ledger` 指定；工具会创建父目录。
- 同目录下会临时创建 `<ledger>.lock/`；正常结束后自动删除。若进程异常崩溃，超过 60 秒的锁目录会被视为 stale。
- 不要把账本或 `var/` 目录提交到 Git；仓库 `.gitignore` 已忽略相关内容。
- 工具不会自动清理旧账本；长期运行时请备份，或按你的审计保留策略归档。
