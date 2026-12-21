# 测试、演示与验证边界

## 1. 环境与命令

要求 Node.js 22+（本次验证使用 Node 24）和 npm 10+。

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run demo
```

一次完整检查也可以使用：

```bash
npm run check
```

该命令执行：

```text
npm run typecheck && npm test && npm run build
```

`npm run demo` 是本地演示，不是单元测试的一部分；它会生成一次性的测试钱包和 `var/` 下的演示文件。`npm run smoke:testnet` 需要网络访问，未包含在默认 CI 中。

## 2. 当前验证结果

截至 `0.1.0` 初始版本：

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，`src/`、`test/`、`examples/` 均被检查 |
| `npm test` | **81 tests passed / 8 test files** |
| `npm run build` | 通过，生成 `dist/` |
| `npm run demo` | 通过，本地临时钱包完成预检、预占、报告 |
| `npm run smoke:testnet` | 通过，Kite Testnet chain id `2368`；验证时最新区块 `22051844` |

测试环境使用 Vitest worker threads（见 `vitest.config.ts`）。测试不需要外部网络、钱包私钥或 RPC。

## 3. 测试矩阵

### `test/networks.test.ts`（4 tests）

- Kite 主网/测试网 chain id、CAIP-2、canonical token、symbol、decimals、EIP-712 name/version；
- symbolic / numeric / hex / CAIP-2 解析；
- 原子金额格式化（18/6/0 位小数）；
- policy asset key 与 explorer URL。

### `test/challenge.test.ts`（13 tests）

- 合法 v2 解析；
- 原始 base64 头、抓包 JSON、已解码 JSON；
- 非 402 状态、缺少 header、坏 base64、错误版本；
- 前导零/零金额、坏 resource URL；
- 一个含非 Kite 选项的挑战仍保留可用 Kite 选项；
- `sameRequirement` 对授权相关字段的比较；
- 报价摘要与 EIP-712 元数据。

### `test/policy.test.ts`（12 tests）

- 合法策略与默认值；
- 地址/资产 key 规范化；
- 未知字段、零地址 payer、空收款方列表；
- 非 canonical 资产、重复预算 ID、坏窗口/零 limit；
- 带 scheme/端口/通配符的 host 拒绝；
- localhost / IPv4 host 接受；
- 非整数、越界 cap；
- 预算存在性。

### `test/payment.test.ts`（13 tests）

- 正常 EIP-712 恢复和摘要；
- base64 `PAYMENT-SIGNATURE` 与抓包；
- 非 v2、Permit2、坏签名格式；
- 不同私钥签名、过期、未来生效、超长有效期、错误 payer；
- accepted 与授权金额不一致；
- `PAYMENT-RESPONSE` 成功/失败与捕获格式。

### `test/ledger.test.ts`（8 tests）

- reserve 初始状态；
- commit/release 终态；
- 重复 authorization key/重复事件；
- 对已关闭预占再次迁移；
- UTC 日/月预算窗口、released 不计入；
- 锁内追加并通过 `readSnapshot` 读回；
- 损坏 JSONL 拒绝；
- 锁冲突失败关闭（fail closed），不会绕过锁。

### `test/guard.test.ts`（16 tests）

- 正常签名 + 策略 + 预算通过；
- 无签名时只检查报价；
- 单笔上限、收款方白名单；
- 篡改签名、预算缺账本；
- accepted 不匹配、resource 不一致；
- 预占一次、重复预占拒绝；
- 跨 nonce 的每日预算；
- 成功链上核验后 commit；
- RPC 错链不 commit；
- release 后禁止复用 nonce；
- 已核销预占不可再次确认；
- 账本报告预算/状态；
- 非法结算响应不触碰账本。

### `test/rpc.test.ts`（10 tests）

- 正常 direct EIP-3009 VRS calldata + Transfer 日志 + canonical block；
- bytes-signature ABI 重载；
- 错链、revert、错目标合约；
- 缺少日志、确认数不足、非 canonical block；
- 金额不一致；
- calldata 签名与预占不同；
- 通过注入 fake RPC 所有结果均为确定性。

### `test/cli.test.ts`（5 tests）

- `--help` / `--version`；
- `inspect → check → reserve → report → release → report` 文件流程；
- 无效挑战拒绝报告；
- 策略含预算但没有 `--ledger` 时退出码 2；
- 未知命令和非法选项退出码 2。

## 4. Mock 与真实内容的边界

必须明确区分：

| 内容 | 数据来源 | 是否代表真实资金/结算 |
| --- | --- | --- |
| 单元测试的挑战、付款、流水 | 随机生成的钱包、nonce、测试金额 | 否 |
| `test/rpc.test.ts` 的交易/receipt/log | 内存 fake RPC 与本地编码 | 否；验证的是代码路径 |
| `npm run demo` 的签名授权 | 一次性测试钱包、EIP-712 本地签名 | 否；没有资金、没有 RPC、没有广播 |
| `npm run smoke:testnet` | 真实 Kite Testnet RPC 的只读 `eth_chainId` / `eth_blockNumber` | 真实网络读取，但不涉及交易 |
| 用户真实 `confirm` | 用户配置的 Kite RPC | 是；需要实际交易和确认数 |

Demo 使用随机临时钱包并不保存私钥，因此其中的签名无法用于真实资金；它用于证明 402 解析、策略、EIP-712 验签、预算和账本路径可执行。文档和输出中都标记了「不发送」。

## 5. 尚未覆盖的真实场景

当前版本测试**没有**：

- 用真实资金向真实 x402 服务完成一次端到端支付与结算；
- 在 Kite 主网或测试网上验证一笔真实 `transferWithAuthorization` 交易；
- 验证 Permit2、ERC-1271/智能账户、EIP-6492、批量结算或 x402 v1；
- 验证经代理/批处理合约发送的结算路径；
- 做多机并发、进程崩溃恢复、磁盘满、fsync 失败的注入测试；
- 做第三方安全审计或形式化验证。

这些不是「已实现但未测试」；除真实链路验证外，多数属于本版本明确不支持或未覆盖的范围。使用真实 `confirm` 时请先用测试网或低额度交易验证 RPC 与 token 实现，并注意 [SECURITY.md](../SECURITY.md) 的限制。

## 6. 手工验证真实链路（建议流程）

1. 复制 `examples/policy.testnet.json` 并替换付款方（自己的测试钱包）、收款方、预算；
2. 用你的 x402 客户端向一个支持 Kite Testnet 的付费 API 请求，保存 402；
3. 保存客户端签名的 `PaymentPayload` 或 `PAYMENT-SIGNATURE`；
4. 先只运行 `check`，再运行 `reserve`；
5. 由你的客户端发送付费请求，保存 `PAYMENT-RESPONSE`；
6. 运行 `confirm --min-confirmations 1` 或更高；
7. 如果结果不确定，先在 Kite 浏览器/ RPC 上查交易与授权状态，不要直接 `release` 后重签；
8. 用 `report --policy` 检查预算。

验证命令示例见 [CLI.md](CLI.md) 和 [README.md](../README.md)。

## 7. CI

`.github/workflows/ci.yml` 在 push 和 pull request 时运行 Node 22 / Node 24 矩阵：

- `npm ci`
- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run demo`
- `node dist/cli.js --help`

CI 不运行 `smoke:testnet`，避免把外部 RPC 可用性变成构建的硬依赖；live smoke 是手动检查。CI 中同样不会使用真实钱包或 funds。

## 8. 添加测试的约定

- 新行为必须覆盖正常路径和异常路径；
- 与网络/资金相关的测试使用注入的 fake RPC 或测试替身，不写死真实密钥；
- 不要在测试或 fixture 中提交真实私钥、助记词或个人信息；
- 使用固定的测试时钟（`FIXED_NOW_MS`）验证有效期，但不要因此承诺真实链上时间；
- 变更 EIP-712 域、canonical token 或预算语义时，同时更新 `docs/ARCHITECTURE.md`、`docs/POLICY.md` 和本文件。
