# 给组织者的提交说明（任务二）

- 活动：KiteAI 第二期开发者活动 · 任务二「自行开发新的 KiteAI 生态项目」
- 项目：**Kite x402 Guard**
- 仓库：https://github.com/artistlogic/kite-x402-guard
- GitHub 身份：`artistlogic`（提交作者使用与本人账号关联的 GitHub noreply 邮箱）
- 初始版本：`0.1.0`
- 提交日期：2026-12-21
- 许可证：MIT

> 任务一「指定仓库持续贡献」不在这份说明中替代。任务一仍需另外向五个指定仓库之一提交有效 PR，并满足每月至少 10 天的要求。

## 1. 项目一句话

Kite x402 Guard 是买方 Agent 本地的 x402 v2 预检策略防火墙和持久化额度台账：先验证 402 报价、本地策略和 EIP-712 授权，再预占预算，结算后用只读 Kite RPC 核验交易并核销。

## 2. 原创性与差异化

检查了指南中五个项目的 README、目录/测试结构和关键源码片段（详见 [RELATED_WORK.md](RELATED_WORK.md)）。这些项目主要覆盖卖方网关、服务探索、协议演示、ZK 证明和 dApp 钱包交互。本项目补齐的是**买方 Agent 本地**的：

- 报价策略检查；
- 固定 Kite EIP-712 域的离线验签；
- 追加式账本、预算和 authorization nonce 防重放；
- Kite 链上 exact 交易/签名/Transfer 日志核验；
- 稳定拒绝原因和自动化友好的 CLI。

本项目不是 fork，没有复制上述项目的代码。协议常量和标准字段经过官方文档、x402 规范与多个参考仓库交叉核对。

## 3. 与 KiteAI 的技术关联证据

| 证据 | 位置 | 验证方式 |
| --- | --- | --- |
| 固定 Kite 主网/测试网：`eip155:2366` / `eip155:2368` | `src/networks.ts` | `npm test` 中 `networks.test.ts`、`challenge.test.ts` |
| 固定 canonical 稳定币：主网 `USDC.e`、测试网 `pieUSD` | `src/networks.ts` | 策略解析只允许这两个网络/资产组合 |
| 固定 EIP-712 domain（name/version/chainId/verifyingContract） | `src/payment.ts` | `payment.test.ts`；`extra` 不一致会拒绝 |
| 使用 Kite RPC 读取 chain id 与区块 | `src/rpc.ts`、`src/cli.ts` | `npm run smoke:testnet`；实际返回 chain id `2368`、区块 `22051844` |
| 校验 Kite token 的直接 EIP-3009 交易 | `src/rpc.ts` | `rpc.test.ts`（mock RPC）；真实验证需测试网交易 |
| 预算和账本按 Kite 网络/资产维度 | `src/ledger.ts`、`src/guard.ts` | `ledger.test.ts`、`guard.test.ts` |
| 与 x402 v2 的买方流程对应 | `src/challenge.ts`、`src/payment.ts`、`src/cli.ts` | 支持 `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE` |

这些关联不依赖项目名称或 README 宣传；核心功能直接使用 Kite 网络参数、Kite 稳定币 EIP-712 域和 Kite RPC。

## 4. 初始提交内容

初始版本 `0.1.0` 是任务二的第一个可运行版本：

- `inspect`：解析和展示 402 报价；
- `check`：策略、验签、有效期、资源 host、预算检查；
- `reserve`：锁内预占和 fsync 持久化；
- `confirm`：只读 Kite RPC 核验并核销；
- `release`：释放未结算预占；
- `report`：账本和预算报告；
- `rpc-check`：只读 RPC 连接与 chain id 检查；
- 严格解析和错误码；
- 81 个自动化测试（8 个测试文件）；
- 中英文代码标识的完整中文 Markdown 文档，包含架构、CLI、策略、测试、部署、对比、安全、贡献和变更记录；
- 演示脚本、策略/报价示例和 `.env.example`；
- GitHub Actions CI（Node 22/24）；
- MIT License。

初始版本直接提交到本人新建仓库的 `main` 分支；后续功能使用任务分支和 PR。初始提交的完整哈希可在仓库主页的 Commit 历史中查看。

## 5. 复现和验证结果

在仓库根目录：

```bash
npm ci
npm run typecheck    # 通过
npm test             # 81 passed / 8 files
npm run build        # 通过
npm run demo         # 通过
npm run smoke:testnet # 通过；2026-12-21 返回 chainId 2368, blockNumber 22051844
```

`npm run demo` 使用一次性测试钱包和本地合成 402，不广播交易；`npm run smoke:testnet` 使用真实 Kite Testnet RPC 的只读请求。单元测试中的交易/receipt 是 mock，不代表真实结算。

## 6. 运行演示

```bash
git clone https://github.com/artistlogic/kite-x402-guard.git
cd kite-x402-guard
npm ci
npm run demo
```

演示输出会显示：

- 选中的测试网报价：`0.001 pieUSD`；
- 有效的 EIP-712 签名、授权的付款方、预算剩余；
- 账本预占 ID；
- 日/月预算使用情况。

## 7. Open Dev Data 登记状态

**初始提交时尚未在 Open Dev Data 中登记。**

按活动指南，先向组织者提供仓库链接和技术关联证据，由其按流程核验/提交。仓库初始版本不会声称已经完成登记。可参考的迁移语法（由有权限的维护者按 Open Dev Data 实际流程使用）：

```text
repadd KiteAI https://github.com/artistlogic/kite-x402-guard
```

登记 PR、公开生态映射生效、Commit 抓取和开发者归因是不同阶段，应以 Open Dev Data 主分支实际记录为准；本仓库的创建、测试通过或 `confirm` 成功都不等于已登记。

## 8. 已知限制（提交时如实说明）

- 仅支持 x402 v2 + `exact` + EIP-3009 EOA 签名；
- 不支持 Permit2、ERC-1271 智能账户签名、EIP-6492、批量/upto/v1；
- 账本是单机文件锁，不是跨主机分布式账本；
- 链上核验依赖用户配置的 Kite RPC，并限定直接发往 canonical token 的交易；
- 没有真实资金/真实 x402 服务的端到端结算测试，没有第三方安全审计；
- 工具不签名、不发送付款，也不保证卖方服务质量。

完整限制见 [README 的安全模型](../README.md#安全模型与已知限制) 与 [SECURITY.md](../SECURITY.md)。

## 9. 后续维护

- 在测试网完成一笔真实小额结算核验；
- 按反馈补齐 ERC-1271/EIP-6492、Permit2 或共享存储；
- 通过任务分支和 PR 提交变更，保留测试和 CHANGELOG；
- 关注 Open Dev Data 登记/归因结果；
- 任务一另行持续向指定仓库提交 PR。

本项目不会用空提交、重复内容、自动修改时间戳或借用他人账号来凑活跃天数。
