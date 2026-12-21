# 参考项目、查重与技术差异化

检查日期：2026-12-21。

在设计 `kite-x402-guard` 之前，按照第二期指南检查了五个指定仓库的 README、目录/测试结构，并阅读了与支付协议、网络参数或钱包交互直接相关的关键源码片段。检查的层级如下，**不声称逐行审计了全部源码**：

| 仓库 | 查阅的文档/结构 | 查阅的关键文件 |
| --- | --- | --- |
| [CarryWang/kite-x402-explorer](https://github.com/CarryWang/kite-x402-explorer) | `README.md`、目录/测试树、其中文/英文说明 | `src/lib/challenge-parser.ts` |
| [BrKDDD/kite-x402-hono](https://github.com/BrKDDD/kite-x402-hono) | `README.md`、`package.json`、`src/`/`tests/`/`docs/` 结构 | `src/payment-challenge.ts`、`src/payment-protection.ts`、`src/networks.ts` |
| [tianzeshi-study/kite-x402-axum](https://github.com/tianzeshi-study/kite-x402-axum) | `README.md`、crate/service 目录与测试树 | `kite-x402-axum/src/kite.rs` |
| [Anyi-zheng/kite-agent-zk-attestation](https://github.com/Anyi-zheng/kite-agent-zk-attestation) | `README.md`、`package.json`、`src/`/`contracts/`/`docs/` 结构 | `src/attestation.ts`（开头与公共验证边界） |
| [gokite-ai/kite_counter_dapp](https://github.com/gokite-ai/kite_counter_dapp) | `README.md`、`src/`/`contracts/`/`docs/`/测试结构 | `src/wallet-session.js` |

## 1. 五个项目各自在做什么

### CarryWang/kite-x402-explorer

定位是 x402 服务目录、探索器和交互式 playground。README 和目录显示它覆盖服务清单、报价解析、协议演示、健康探测、本地证明/回执导出、测试网诊断和多 agent 共识原型；它同时包含前端和后端代理。`challenge-parser.ts` 的职责是解码 `PAYMENT-REQUIRED` 并格式化金额/是否 Kite 网络。它的强项是**发现、展示和演示**，不是买方 Agent 的本地策略/预算执行。

### BrKDDD/kite-x402-hono

这是一个 Bun/Hono 的**卖方反向代理模板**。README 显示它强调 facilitator 能力探测、请求/响应限制、上游重定向拒绝、幂等、nonce guard、并发准入、结算回执、交付验收、诊断和多种静态检查。`payment-challenge.ts` 是 operator 侧的未付款挑战检查器；`payment-protection.ts` 是服务端幂等/防重放保护。它解决的是服务端接受付款和执行交付，不是买方钱包在签署前的策略。

### tianzeshi-study/kite-x402-axum

Rust + Axum 的卖方 wrapper，包含可复用 crate 和 service。README/目录显示它支持多网络/多资产报价、route 定价、facilitator 校验与结算、持久化结算、对账、webhook、限流、回放保护、密钥/日志隐私等。`kite.rs` 定义了固定的 Kite 主网/测试网、canonical 稳定币、EIP-712 名称/版本和价格解析。它和本项目都使用同一组 Kite canonical 常量，但侧重卖方/运营方。

### Anyi-zheng/kite-agent-zk-attestation

面向 Agent 状态的零知识证明与链上锚定协议。README 和 `src/attestation.ts` 显示它处理证明 schema、public inputs、epoch 单调性、digest、归档/裁剪、验证器接口以及 x402 证明关联。它证明的是 agent/state 的某些性质，不提供买方本地的报价策略、预算台账和通用交易核验 CLI。

### gokite-ai/kite_counter_dapp

官方 Counter dApp 示例，使用 React/Vite/Tailwind/Ethers.js 与 Kite Testnet 钱包交互。README/目录显示它强调钱包发现、链切换、撤回/重试、提交结果不确定时的状态保护、交易跟踪和测试。它展示的是 dApp 端钱包/合约交互，不具备 x402 买方授权策略或预算功能。

## 2. 查重结论与缺口

五个项目覆盖了：

- 卖方网关和结算；
- 服务探索、报价展示和协议演示；
- 卖方测试/诊断/交付验收；
- Agent 状态 ZK 证明；
- dApp 钱包交互。

它们**没有**在本仓库采用的组合上提供可直接复用的买方本地能力：

1. 以本地策略文件约束 402 报价（网络、资产、收款方、资源 host、单笔、超时、授权有效期、日/月预算）；
2. 在签名后用固定 Kite EIP-712 域做独立验签，并比较 `accepted` 与已签名授权；
3. 用追加式账本对同一 nonce 做预占/核销/释放，防并发重复和预算绕过；
4. 结算后通过 Kite RPC 校验 exact calldata、批准签名、Transfer 日志、receipt/canonical block 和确认数；
5. 用单个零密钥 CLI 输出稳定 reason code，供 Agent 自动决策。

因此，本项目不是对上述项目的改名、模板复制或重复实现。它也没有把「卖方网关」重新包装成「买方 preflight」。如果你发现已有项目实现了相同能力，请开 Issue 指出，维护者应以查重为先。

## 3. 复用的不是代码

本项目没有复制上述仓库的代码。公开查阅仅用于理解协议事实、网络参数和设计权衡。Kite 常量经过多个来源交叉核对：

- Kite 官方文档：[Network Information](https://docs.gokite.ai/kite-chain/1-getting-started/network-information)、[Service Provider Guide](https://docs.gokite.ai/passport/seller)；
- `BrKDDD/kite-x402-hono` 的 `src/networks.ts`（主网/测试网 CAIP-2、token、name/version、decimals）；
- `tianzeshi-study/kite-x402-axum` 的 `kite-x402-axum/src/kite.rs`；
- x402 官方文档：[v1→v2 migration](https://docs.x402.org/guides/migration-v1-to-v2)、[Exact scheme](https://docs.x402.org/schemes/exact)；
- x402 官方仓库的 EIP-3009 类型和 ABI 定义（`authorizationTypes`、`eip3009ABI`）。

这些引用只用于确保网络/协议常量正确；本项目自己的策略、验签组合、账本、RPC 核验、CLI、测试和文档为原创实现。若未来显式复用任何第三方代码，应遵守其许可证并在 `NOTICE`/文档中标注来源。

## 4. 设计对比

| 维度 | 卖方网关类项目 | Kite x402 Guard |
| --- | --- | --- |
| 主要信任方向 | 不信任买方请求，保护卖方 | 不信任卖方报价/回执，保护买方 |
| 运行位置 | 服务端/边缘 | Agent 本地/同主机 |
| 核心状态 | 请求幂等、settlement、交付 | 本地预算、nonce 预占、已批准授权 |
| 是否持有钱包签名能力 | 通常不需要买方私钥 | 不需要；完全不签名 |
| 结算后的动作 | 决定是否返回受保护资源 | 只读核验并核销账本 |
| 失败关闭 | 不向未付款买家交付 | 不批准、不预占或拒绝核销 |
| 多租户/共享账本 | 服务端全局状态 | v0.1 单机单账本；共享后端是后续方向 |

这种互补关系使本项目可以和一个卖方网关同时使用：Agent 用 Guard 在本地决定是否签/发，卖方仍运行自己的 x402 网关。两者不是替代关系。

## 5. 信息边界声明

- 查阅的是 GitHub 公开内容和仓库中列出的文件树/测试名，不包含私有代码、内部数据或未公开设计文档。
- 上述 README 描述基于检查日期的公开版本；项目后续可能演进。
- 本仓库没有声称自己已被 Kite 官方、x402 基金会或 Electric Capital 审核/认证。
- Open Dev Data 的登记状态见 [SUBMISSION.md](SUBMISSION.md) 和仓库 README；登记由组织者/官方流程确认，不由本仓库自行宣称。
