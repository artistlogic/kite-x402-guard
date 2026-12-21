# Kite x402 Guard

**面向买方 Agent 的 x402 v2 预检策略防火墙与持久化额度台账，专为 Kite 生态设计。**

[![CI](https://github.com/artistlogic/kite-x402-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/artistlogic/kite-x402-guard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-339933.svg)](package.json)

Kite x402 Guard 在 Agent 把 `PAYMENT-SIGNATURE` 发给付费 API **之前**，在本地回答四个问题：

1. 这个 402 报价的支付网络、资产、收款方、金额和资源域名是否被我的策略允许？
2. EIP-712 授权是否由我的付款账户签署，签名、金额、收款方和有效期是否一致？
3. 这笔支出是否会让今日或本月预算超限，这个授权 nonce 是否已被预占或使用？
4. 结算之后，Kite 链上的交易是否真的包含这笔经过批准的 EIP-3009 授权？

工具只做预检、预占、确认和审计，**不会生成私钥、不会签名、不会发送 HTTP 请求、不会广播交易**。本版本聚焦 x402 v2 的 `exact` 方案和 EIP-3009（`transferWithAuthorization`）。

- 活动类型：KiteAI 第二期「任务二 · 原创项目开发」
- 初始版本：`0.1.0`
- 主网/测试网：Kite Mainnet `eip155:2366` / Kite Testnet `eip155:2368`
- 许可证：[MIT](LICENSE)
- 仓库：[artistlogic/kite-x402-guard](https://github.com/artistlogic/kite-x402-guard)

> 本项目不能替代第二期的任务一。任务一仍需要在指南列出的五个指定仓库之一持续提交 PR，并满足每月至少 10 天有效贡献的要求。

---

## 目录

- [为什么需要它](#为什么需要它)
- [与 KiteAI 的技术关联](#与-kiteai-的技术关联)
- [功能清单](#功能清单)
- [快速开始](#快速开始)
- [本地演示](#本地演示)
- [真实工作流](#真实工作流)
- [策略示例](#策略示例)
- [命令总览](#命令总览)
- [架构](#架构)
- [安全模型与已知限制](#安全模型与已知限制)
- [项目结构](#项目结构)
- [测试与检查](#测试与检查)
- [文档](#文档)
- [参考项目与差异化](#参考项目与差异化)
- [Open Dev Data 登记状态](#open-dev-data-登记状态)
- [持续维护计划](#持续维护计划)
- [贡献、安全与许可证](#贡献安全与许可证)

---

## 为什么需要它

x402 用 HTTP 402 把「报价」和「付款」交给 Agent 自主完成。卖方返回的 `accepts` 是不可信输入；一个 Agent 如果只读取 `accepts[0]` 就签名，会遇到：

- 收款地址被换成攻击者地址；
- 金额、资产、网络被替换，或 EIP-712 domain 被伪造；
- 同一份授权或 nonce 在重试中被重复计入或重复使用；
- Agent 在多轮调用中超出每日/每月额度；
- 卖出方返回的 `PAYMENT-RESPONSE` 声称成功，但链上交易其实不存在、已回滚、不是目标 token、或授权内容不一致；
- 服务端网关已经成熟，但**买方 Agent 自己**缺少本地策略和账本。

Kite 生态里已经有优秀的卖方网关、浏览器和证明工具（见[参考项目](#参考项目与差异化)）。Kite x402 Guard 选择互补的一侧：**买方本地的支付前置检查和可审计台账**，不依赖中心化服务，不需要托管私钥，也不抢占卖方结算流程。

## 与 KiteAI 的技术关联

本项目不是「名字里带 Kite」。实际技术连接如下：

| 关联点 | 实现位置 | 说明 |
| --- | --- | --- |
| Kite 主网/测试网参数 | [`src/networks.ts`](src/networks.ts) | 固定 `eip155:2366` / `eip155:2368`、RPC、区块浏览器与 canonical 稳定币 |
| Kite x402 canonical token | [`src/networks.ts`](src/networks.ts) | 主网 `USDC.e`（6 位小数）与测试网 `pieUSD`（18 位小数）合约地址 |
| EIP-712 域绑定 | [`src/payment.ts`](src/payment.ts) | `chainId`、`verifyingContract`、`name/version` 全部来自固定 Kite 常量，而不是卖方可控的 `extra` 字段 |
| x402 v2 协议 | [`src/challenge.ts`](src/challenge.ts)、[`src/headers.ts`](src/headers.ts) | 解析 `PAYMENT-REQUIRED`、`PAYMENT-SIGNATURE`、`PAYMENT-RESPONSE`，支持 base64 头、HTTP 抓包和已解码 JSON |
| Kite 链上核验 | [`src/rpc.ts`](src/rpc.ts) | 只读 RPC：校验 chain id、receipt 状态、canonical block、确认数、`transferWithAuthorization` calldata 与 Transfer 日志 |
| 预算与防重放 | [`src/ledger.ts`](src/ledger.ts) | 按 Kite 网络/稳定币维度记录预占、核销、释放；每笔授权 nonce 只允许一次有效预占 |
| 面向 Kite Agent 的操作界面 | [`src/cli.ts`](src/cli.ts) | 可直接在 Agent 运行的本地主机上以 CLI 编排「检查 → 预占 → 发送 → 确认」 |

外部依据：

- [Kite Network Information](https://docs.gokite.ai/kite-chain/1-getting-started/network-information)（chain id、RPC、浏览器）
- [Kite x402 Service Provider Guide](https://docs.gokite.ai/passport/seller)（x402 流程）
- [x402 v2 迁移指南](https://docs.x402.org/guides/migration-v1-to-v2)（`PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE`）
- [x402 Exact scheme](https://docs.x402.org/schemes/exact)（EIP-3009 授权与设置）

## 功能清单

- **严格解析 x402 v2**：校验 base64 规范性、JSON 结构、版本、金额、地址、URL、超时和每个支付选项。
- **本地策略引擎**：固定付款账户、收款方白名单、资源域名白名单、单笔上限、challenge 超时上限、授权剩余有效期上限、UTC 日/月预算。
- **EIP-712 离线验签**：使用固定 Kite 链和 token 域恢复 signer；校验 `from/to/value/nonce/validAfter/validBefore`；拒绝高 s、过期、尚未生效和超长有效期授权。
- **防重放与预算预占**：在独占锁内读取账本、检查 nonce 是否已用、检查预算、追加预占事件；使用 fsync 持久化。
- **链上结算核验**：确认交易目标为已知 Kite 稳定币、calldata 为 EIP-3009 `transferWithAuthorization`、签名与预占完全一致、存在匹配 Transfer 日志、receipt 成功、区块仍为 canonical、确认数达标。
- **只读 RPC 体检**：`rpc-check` 验证 RPC 的 chain id 与最新区块，不发送交易。
- **可审计账本报告**：按 UTC 日/月统计预算使用，展示 reserved / committed / released 状态和交易哈希。
- **明确失败原因**：稳定错误码（例如 `budget_limit_exceeded`、`payment_expired`、`authorization_already_reserved`）供 Agent 自动决策。
- **零密钥运行**：CLI 不读取钱包私钥，不包含签名命令；演示脚本只使用一次性测试钱包，并在输出中明确说明。
- **工程化配套**：TypeScript strict、Vitest 测试、构建检查、GitHub Actions CI、完整 Markdown 文档、示例配置和 MIT 许可证。

## 快速开始

要求：Node.js 22 或更高版本（开发与验证使用 Node 24），npm 10+。不需要钱包私钥或 API key。

```bash
git clone https://github.com/artistlogic/kite-x402-guard.git
cd kite-x402-guard
npm ci
npm run check
```

`npm run check` 会依次执行：

```bash
npm run typecheck
npm test
npm run build
```

查看 CLI：

```bash
node dist/cli.js --help
node dist/cli.js --version
```

也可以直接使用开发入口：

```bash
npm run guard -- --help
```

### 读取真实 Kite 测试网（只读）

```bash
npm run smoke:testnet
```

或：

```bash
node dist/cli.js rpc-check --network testnet --json
```

该命令只调用 `eth_chainId` 和 `eth_blockNumber`，不发起交易。

## 本地演示

```bash
npm run demo
```

演示会生成一个**一次性测试钱包**，在本地构造 402 报价、签名 EIP-712 授权、执行 `check` 和 `reserve`，最后输出账本报告。它不会调用 RPC，不会使用真实资金，也不会广播交易。运行结果会写入 `var/`（已加入 `.gitignore`），便于检查生成的 `challenge.json`、`policy.json`、`payment.json` 和 `ledger.jsonl`。

一次真实运行的输出（钱包地址和 nonce 每次都会变化）：

```text
Kite x402 Guard local demo
Network: Kite Testnet (eip155:2368)
Payer: 0x...
Payee: 0x...
Amount: 0.001 pieUSD

[1/3] Preflight check (challenge + signed authorization + policy)
  Decision: OK (ok)
  Selected: option 0, 0.001 pieUSD, 0x...
  EIP-712 digest: 0x...
  Signature valid: yes; authorization valid: yes
  Budget after payment: demo-daily=1000000000000000 atomic units (remaining 9000000000000000); ...

[2/3] Reserve the authorization in the append-only ledger
  Decision: OK (ok)
  Ledger written: yes
  Reservation id: 17faf1d9-...

[3/3] Ledger report
  Reservations: 1 reserved, 0 committed, 0 released
  Budget demo-daily (day): used 0.001, remaining 0.009, limit 0.01
  Budget demo-monthly (month): used 0.001, remaining 0.049, limit 0.05

The demo generated an ephemeral test wallet and signed a test authorization locally.
It did not use real funds, call an RPC endpoint, or broadcast a transaction.
```

## 真实工作流

下面的流程用于一个真实的 x402 v2 付费服务。**签名和发送请求由你的 Agent / 钱包完成；本工具只负责预检、预占、确认和记录。**

### 1. 捕获 402 报价

把服务返回的 402 响应保存为下列任意一种形式：

1. 已解码的 `PaymentRequired` JSON；
2. 原始 base64 `PAYMENT-REQUIRED` 头；
3. 抓包 JSON：

```json
{
  "status": 402,
  "headers": {
    "PAYMENT-REQUIRED": "<base64>"
  }
}
```

可先查看报价：

```bash
node dist/cli.js inspect --challenge challenge.txt --json
```

### 2. 编写本地策略

示例（Kite Testnet，`pieUSD`）：

```json
{
  "version": 1,
  "payer": "0x1111111111111111111111111111111111111111",
  "allowedPayees": ["0x2222222222222222222222222222222222222222"],
  "allowedResourceHosts": ["api.example.com"],
  "clockSkewSeconds": 30,
  "limits": {
    "eip155:2368:0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A": {
      "maxPerPayment": "5000000000000000",
      "maxChallengeTimeoutSeconds": 300,
      "maxAuthorizationLifetimeSeconds": 300,
      "budgets": [
        { "id": "daily", "window": "day", "limit": "10000000000000000" },
        { "id": "monthly", "window": "month", "limit": "50000000000000000" }
      ]
    }
  }
}
```

`payer`、`allowedPayees` 和金额必须替换成实际值。完整字段说明见 [docs/POLICY.md](docs/POLICY.md)。

### 3. Agent 生成签名授权

按 x402 v2 / EIP-3009 生成 `PAYMENT-SIGNATURE`。本工具不提供签名命令，也不接触私钥。把签名请求保存为以下任意形式：

- 解码后的 `PaymentPayload` JSON；
- 原始 base64 `PAYMENT-SIGNATURE` 头；
- 抓包 JSON `{ "headers": { "PAYMENT-SIGNATURE": "<base64>" } }`。

### 4. 付款前检查并预占

```bash
node dist/cli.js check \
  --challenge challenge.txt \
  --policy policy.json \
  --payment payment.txt \
  --ledger var/ledger.jsonl \
  --json
```

确认返回 `"ok": true` 后，**先**预占，**再**把请求发给卖方：

```bash
node dist/cli.js reserve \
  --challenge challenge.txt \
  --policy policy.json \
  --payment payment.txt \
  --ledger var/ledger.jsonl \
  --json
```

保存返回的 `ledger.reservationId`。

> 预占是防重复扣款的一部分：在确认、释放或换用新 nonce 之前，同一授权不能再次预占。若本地在同一秒内发生并发，账本目录锁会串行化写入。

### 5. 发送付费请求

由你的 Agent 把 `PAYMENT-SIGNATURE` 发给服务。服务成功后通常返回 `PAYMENT-RESPONSE` 头；把该头保存为文件，或直接记录其中的交易哈希。

### 6. 在 Kite 上核验结算

使用 `PAYMENT-RESPONSE` 文件：

```bash
node dist/cli.js confirm \
  --ledger var/ledger.jsonl \
  --id <reservationId> \
  --response settlement-response.txt \
  --min-confirmations 1 \
  --json
```

或直接给出交易哈希（例如从 `PAYMENT-RESPONSE` 的 `transaction` 字段取得）：

```bash
node dist/cli.js confirm \
  --ledger var/ledger.jsonl \
  --id <reservationId> \
  --tx 0x<transaction-hash> \
  --min-confirmations 1 \
  --json
```

`confirm` 会检查：

- RPC 的 chain id 是否与预占网络一致；
- 交易是否已打包，receipt 是否为成功状态；
- receipt 所在区块是否仍是 canonical；
- 确认数是否达到 `--min-confirmations`；
- `to` 是否为预占的 Kite 稳定币合约；
- calldata 是否直接调用 `transferWithAuthorization`，且 from / to / value / validAfter / validBefore / nonce 与预占一致；
- calldata 携带的签名是否就是预占时批准的签名；
- receipt 中是否存在相同 token、from、to、value 的 `Transfer` 日志。

只有全部通过，账本才从 `reserved` 变为 `committed`。

### 7. 查看账本和预算

```bash
node dist/cli.js report --ledger var/ledger.jsonl --policy policy.json
```

未确认且确定不会结算时，明确释放：

```bash
node dist/cli.js release \
  --ledger var/ledger.jsonl \
  --id <reservationId> \
  --reason "user cancelled before request was sent"
```

释放不会撤销已签名授权，也不会撤销链上转账；释放后应使用新的 nonce。

## 策略示例

- [`examples/policy.testnet.json`](examples/policy.testnet.json)：Kite Testnet `pieUSD`，占位付款方/收款方。
- [`examples/challenge.testnet.json`](examples/challenge.testnet.json)：合成的 402 报价，金额 0.001 pieUSD，仅用于演示解析。
- [`examples/README.md`](examples/README.md)：示例说明和替换清单。
- [`.env.example`](.env.example)：不含密钥的环境变量示例（CLI 以参数为准，不自动加载 `.env`）。

## 命令总览

| 命令 | 作用 | 是否写入账本 | 是否访问网络 |
| --- | --- | --- | --- |
| `inspect` | 解码并展示 402 报价 | 否 | 否 |
| `check` | 检查报价、策略、签名和预算 | 否 | 否 |
| `reserve` | 同一套检查并在锁内预占 | 是 | 否 |
| `confirm` | 只读核验 Kite 交易并核销预占 | 是（核销） | 是（RPC） |
| `release` | 释放未结算预占 | 是 | 否 |
| `report` | 汇总账本与预算 | 否 | 否 |
| `rpc-check` | 检查 RPC chain id 与最新区块 | 否 | 是（RPC） |

详细参数、输入格式、退出码和错误码见 [docs/CLI.md](docs/CLI.md)。策略字段和预算语义见 [docs/POLICY.md](docs/POLICY.md)。

## 架构

```mermaid
flowchart LR
  A[402 challenge<br/>PAYMENT-REQUIRED] --> B[parse / validate<br/>challenge]
  P[Local policy] --> C[policy firewall<br/>network, asset, payee, host, cap]
  B --> C
  Q[Signed payment<br/>PAYMENT-SIGNATURE] --> D[EIP-712 verification<br/>pinned Kite domain]
  C --> D
  D --> E[evaluate budgets<br/>ledger snapshot]
  E --> F{decision}
  F -->|blocked| X[reason codes<br/>no payment sent]
  F -->|ok| G[reserve in ledger<br/>lock + fsync]
  G --> H[Agent sends payment<br/>outside this tool]
  H --> I[PAYMENT-RESPONSE<br/>or tx hash]
  I --> J[verify on Kite<br/>receipt + calldata + log]
  J -->|verified| K[commit reservation]
  J -->|failed| L[keep reserved / release]
  K --> M[report / audit]
```

- 账本是追加式 JSONL，而不是数据库；状态由事件折叠而来。
- 预占、核销、释放都使用独占目录锁，避免本机多进程重复写入。
- 预算按 UTC 日/月窗口计算，已释放预占不占额度，已核销和待处理预占仍占用。
- 完整模块职责、状态机和并发策略见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 安全模型与已知限制

### 保证的检查

- 只接受 x402 v2；解析失败、规格错误、不支持的方案/网络/资产会被拒绝。
- EIP-712 域由本仓库固定的 Kite 常量构造；不信任卖方的 `extra.name/version`。
- 签名必须恢复为 `authorization.from`，且 `from` 必须等于策略中的 `payer`。
- 校验 `accepted.amount == authorization.value`、`accepted.payTo == authorization.to`、网络、资产、资源 URL（若两边都有）。
- 拒绝过期、未生效、有效期超过策略上限、高 s 签名和已被预占/核销/释放的 authorization key。
- 确认阶段要求 direct token call、匹配的 EIP-3009 calldata 与签名、Transfer 日志、成功 receipt、canonical block 和确认数。
- 本工具不签名、不发送、不广播、不打印或保存钱包私钥。

### 已知限制

- **仅 EIP-3009 / exact**：暂不支持 Permit2、ERC-1271 智能合约账户、EIP-6492 预部署签名、批量结算、`upto` 或 x402 v1。遇到这些会明确拒绝，不会静默降级。
- **单一本地账本**：锁和预算状态是本机的，不是跨机器共识。多副本 Agent 应各自使用独立策略/账本，或等待后续版本的共享存储适配器。
- **RPC 信任边界**：确认依赖你配置的 Kite RPC；工具校验 chain id、canonical block 和交易内容，但不能证明 RPC 不撒谎。生产环境应使用可信 RPC 或自建节点。
- **直接调用限制**：只识别直接发往 canonical token 合约的 `transferWithAuthorization`。经代理/多签/批处理合约的结算目前不支持。
- **不保证交付**：预检通过和链上结算成功都不等于卖方一定返回正确内容，也不构成对服务质量的担保。
- **本地策略不是钱包级限制**：策略文件可以被本地管理员修改；真正的高价值资金应由硬件钱包、多签或 Passport 会话上限等机制进一步约束。
- **尚未进行第三方安全审计**：`0.1.0` 是初始版本，请先在测试网和低额度环境验证，再用于主网。
- **账本文件不加密**：账本包含公开的付款地址、nonce、签名和交易哈希；请勿把私钥、助记词或 API 凭据写入任何输入文件。

## 项目结构

```text
kite-x402-guard/
├─ src/
│  ├─ cli.ts            # 命令入口与人类可读/JSON 输出
│  ├─ guard.ts          # 检查、预占、确认、释放和报告编排
│  ├─ challenge.ts      # x402 PaymentRequired / requirement 解析
│  ├─ payment.ts        # PaymentPayload、EIP-712、结算响应解析
│  ├─ policy.ts         # 本地策略 schema 与默认限制
│  ├─ ledger.ts         # 追加式账本、目录锁、预算窗口
│  ├─ rpc.ts            # Kite 只读 JSON-RPC 与交易核验
│  ├─ networks.ts       # Kite 网络与 canonical token 常量
│  ├─ headers.ts        # base64/JSON header 解码和捕获格式
│  ├─ validation.ts     # 地址、uint256、URL 等校验
│  ├─ errors.ts         # 错误层级
│  ├─ io.ts             # 有界 UTF-8 / JSON 文件读取
│  └─ version.ts        # 包版本读取
├─ test/                # Vitest：解析、策略、签名、账本、RPC、CLI
├─ examples/            # 本地演示、RPC smoke、策略/报价示例
├─ docs/                # 架构、CLI、策略、测试、部署、参考项目、提交说明
├─ .github/workflows/   # CI
├─ README.md
├─ CHANGELOG.md
├─ CONTRIBUTING.md
├─ SECURITY.md
├─ LICENSE
├─ .env.example
├─ package.json
├─ package-lock.json
├─ tsconfig.json
├─ tsconfig.build.json
└─ vitest.config.ts
```

## 测试与检查

截至 `0.1.0` 初始版本：

- `npm run typecheck`：通过（TypeScript strict，包含 `src`、`test`、`examples`）。
- `npm test`：81 个测试通过，8 个测试文件。
- `npm run build`：通过，生成 `dist/`。
- `npm run demo`：通过，使用一次性测试钱包完成本地预检和预占。
- `npm run smoke:testnet`：通过，读取 Kite Testnet chain id `2368`；2026-12-21 的验证返回最新区块 `22051844`。

测试覆盖：base64/捕获格式、版本/字段校验、Kite 常量、策略默认值/非法字段、EIP-712 验签/过期/未来生效/超长有效期、防重放、UTC 日/月预算、账本状态机、损坏账本拒绝、锁冲突失败、RPC 目标/签名/日志/确认数/canonical block 校验、CLI 文件流程。测试中的交易/RPC 是显式 mock，不代表真实结算。

详见 [docs/TESTING.md](docs/TESTING.md)。

## 文档

- [架构与模块职责](docs/ARCHITECTURE.md)
- [CLI 命令、输入格式与退出码](docs/CLI.md)
- [策略 schema、预算与错误码](docs/POLICY.md)
- [测试、演示与验证边界](docs/TESTING.md)
- [本地部署、运维与排障](docs/DEPLOYMENT.md)
- [五个参考项目的对比与差异化](docs/RELATED_WORK.md)
- [给组织者的提交说明](docs/SUBMISSION.md)
- [贡献指南](CONTRIBUTING.md)
- [安全策略](SECURITY.md)
- [变更记录](CHANGELOG.md)

## 参考项目与差异化

本项目的设计前，检查了指南中的五个仓库的 README、目录结构、测试目录和相关源码/关键片段；没有复制它们的代码，也没有沿用它们的网关实现。对比结论：

- `CarryWang/kite-x402-explorer`：偏服务发现、浏览器和 x402 交互式沙盒；
- `BrKDDD/kite-x402-hono`：偏卖方反向代理、并发/重试/幂等与生产交付验证；
- `tianzeshi-study/kite-x402-axum`：偏 Rust 卖方网关与结算账本；
- `Anyi-zheng/kite-agent-zk-attestation`：偏 Agent 零知识证明与链上锚定；
- `gokite-ai/kite_counter_dapp`：偏 dApp 前端与钱包交互。

Kite x402 Guard 的差异点是 **买方 Agent 本地的策略预检 + EIP-712 验签 + 持久化预算/防重放台账 + Kite 链上结算核验**。详细对比、参考文件列表和信息边界见 [docs/RELATED_WORK.md](docs/RELATED_WORK.md)。

## Open Dev Data 登记状态

本仓库初始提交时的状态：**尚未在 Open Dev Data 中登记**。

按本期指南，仓库链接和上面的技术关联证据应先提交组织者核验；Open Dev Data 的登记由官方流程处理。登记相关参考：

- [Open Dev Data 仓库](https://github.com/electric-capital/open-dev-data)
- KiteAI 生态条目由迁移文件维护，例如 `repadd KiteAI <repo-url>` 形式；实际登记状态以 Open Dev Data 主分支记录为准。

如果组织者需要登记 PR 的文本，[docs/SUBMISSION.md](docs/SUBMISSION.md) 提供了可直接使用的仓库说明和关联证据清单。**请勿把“仓库已创建”或“预检通过”当作已登记**。

## 持续维护计划

初始版本之后计划按真实反馈继续：

- `v0.2`：ERC-1271 / EIP-6492 智能账户签名验证、Permit2 支付载荷、更多可配置的预算维度；
- `v0.3`：SQLite 或可插入的账本后端、导出 CSV/JSONL、Prometheus 指标或结构化审计事件；
- `v0.4`：可选的本地 HTTP sidecar 接口，让 Agent 以统一方式调用预检/预占/确认；
- 测试网真实付费流程验证、更多失败注入和恢复场景；
- 文档和集成示例：Kite Passport、x402 客户端和常见 Agent 框架。

本计划不是已完成功能；当前版本严格以 README 中的「功能清单」和 [CHANGELOG.md](CHANGELOG.md) 为准。维护时会优先保留有意义的 Commit、测试和版本记录，不以空提交或重复内容刷活跃天数。

## 贡献、安全与许可证

欢迎通过 Issue 和 PR 参与。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，并使用本人 GitHub 身份提交 Commit 和 PR。

安全问题请不要在公开 Issue 中披露可利用细节；请按 [SECURITY.md](SECURITY.md) 的说明私下报告。

本项目使用 [MIT License](LICENSE)。
