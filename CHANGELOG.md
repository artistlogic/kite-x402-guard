# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格。版本使用 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-12-21

### Added

- 初始的买方侧 x402 v2 预检 CLI 和库。
- 解析 `PAYMENT-REQUIRED`、`PAYMENT-SIGNATURE`、`PAYMENT-RESPONSE` 的 base64 头、已解码 JSON 和 HTTP 抓包格式。
- 固定 Kite Mainnet `eip155:2366` / Testnet `eip155:2368`、canonical 稳定币、RPC 和 EIP-712 域常量。
- 本地策略引擎：
  - 付款方固定；
  - 收款方白名单；
  - resource hostname 白名单；
  - 单笔金额上限；
  - challenge 超时上限；
  - 授权剩余有效期上限；
  - UTC 日/月预算。
- EIP-712 签名恢复和授权验证，包括 payer、金额、收款方、网络、资产、有效期、high-s 拒绝。
- 追加式 JSONL 账本：
  - `reserved` / `committed` / `released` 状态机；
  - 独占目录锁；
  - 每次追加 fsync；
  - 同一 authorization key 禁止重复预占/核销/复用；
  - UTC 预算窗口聚合。
- Kite 只读 RPC 客户端与结算核验：
  - chain id；
  - receipt 成功；
  - canonical block；
  - 确认数；
  - 直接 EIP-3009 `transferWithAuthorization` calldata；
  - 签名、授权字段和 Transfer 日志匹配。
- CLI 命令：`inspect`、`check`、`reserve`、`confirm`、`release`、`report`、`rpc-check`。
- 人类可读和 `--json` 输出；稳定 reason code 和退出码。
- 本地演示脚本（一次性测试钱包）与 Kite Testnet 只读 RPC smoke 脚本。
- 81 个 Vitest 测试，覆盖协议解析、策略、验签、账本、RPC 核验和 CLI。
- 完整中文 Markdown 文档：架构、CLI、策略、测试、部署、参考项目对比、提交说明。
- GitHub Actions CI（Node 22/24）。
- MIT License、`.env.example`、示例策略和挑战文件。

### Security

- 不读取、不保存、不打印钱包私钥；不提供签名/发送/广播命令。
- EIP-712 域不信任卖方 `extra`，使用固定 Kite 常量。
- 账本损坏、锁冲突、未知策略字段和未知支付方案均 fail closed。
- 当前明确拒绝 Permit2、ERC-1271、EIP-6492、x402 v1 和经代理的结算路径。

### Known limitations

- 尚未在真实 x402 付费服务上完成真实资金端到端结算测试。
- 单机文件账本，不是跨主机分布式锁。
- RPC 核验依赖用户配置的节点。
- 初始版本未做第三方安全审计。

[0.1.0]: https://github.com/artistlogic/kite-x402-guard/releases/tag/v0.1.0
