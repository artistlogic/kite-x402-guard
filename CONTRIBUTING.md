# 贡献指南

感谢你考虑为 Kite x402 Guard 做贡献。项目服务于 Kite 生态中 Agent 付款安全，因此请优先保证**可验证的正确性**，而不是增加表面功能。

## 开始之前

1. 搜索现有 Issues、已开启/已合并 PR，确认问题未被解决；
2. 对较大的行为/接口/策略语义变更，先开 Issue 说明问题、方案、影响范围和测试计划；
3. 在 Issue 或 PR 中说明你本人使用该功能的场景；
4. 如果你使用 AI 辅助，仍必须自己理解代码、验证行为并对提交负责。

## 开发环境

- Node.js 22+（推荐 24）
- npm 10+
- 无需钱包私钥、RPC key 或真实资金

```bash
git clone https://github.com/artistlogic/kite-x402-guard.git
cd kite-x402-guard
npm ci
npm run typecheck
npm test
npm run build
npm run demo
```

可选的真实网络只读检查：

```bash
npm run smoke:testnet
```

## 分支与提交

- 从最新的 `main` 创建任务分支，例如 `feat/erc1271-support`、`fix/ledger-lock-window`、`docs/policy-examples`；
- 一个分支聚焦一个主题；不要混入格式化整个仓库或无关改动；
- 使用清晰、可审阅的 Commit；避免空提交或无意义拆分；
- 提交前运行 `npm run check`；
- 涉及界面/CLI 输出的变更，请在 PR 中给出命令和实际输出；
- 涉及账本、策略、EIP-712、RPC 的变更必须附回归测试。

### GitHub 身份

所有计入贡献的 Commit/PR 必须由实际贡献者本人账号提交：

```bash
git config user.name "你的名字"
git config user.email "你的 GitHub 关联邮箱或 <id>+<username>@users.noreply.github.com"
```

提交后请确认 GitHub Commit 页面显示作者关联到你的账号。多人协作时保留各自作者信息。

## 代码约定

- TypeScript strict；避免 `any`，不得用 `@ts-ignore` 绕过类型问题；
- ESM 导入使用 `.js` 扩展名（NodeNext）；
- 所有外部输入都按不可信数据处理；保持有界读取、地址/金额/字节长度校验；
- 输入失败必须 fail closed；不得静默忽略未知策略字段或账本错误；
- 金额使用 string + BigInt，禁止浮点运算；
- 不要引入远程遥测或把远程内容当指令执行；
- 不要提交 `node_modules/`、`dist/`、`var/`、账本、`.env`、密钥或构建产物；
- 更新公开行为时同步更新 `README.md`、相关 `docs/`、`CHANGELOG.md`；
- 保持原有命令输出中 `paymentSent: false` 的真实性。

## 测试要求

至少运行：

```bash
npm run typecheck
npm test
npm run build
```

新增功能需要：

- 正常路径测试；
- 错误/边界路径测试；
- 对安全相关拒绝路径验证「没有写入账本/不会误报成功」；
- 不依赖真实 RPC 或网络的确定性测试（RPC 通过注入实现）。

真实网络验证不能替代单元测试，也不能在测试中写入真实私钥或资金。

## Pull Request 清单

- [ ] 关联 Issue 或解释了背景；
- [ ] 只改了必要范围；
- [ ] `npm run check` 通过；
- [ ] 新增/更新了测试；
- [ ] 更新了文档和 CHANGELOG（如适用）；
- [ ] 没有提交密钥、账本、构建产物或个人信息；
- [ ] 说明了 AI 辅助范围（如有）；
- [ ] 确认作者身份与 GitHub 账号关联；
- [ ] 没有把 mock/demo 描述成真实结算。

## 安全相关贡献

- 不要在公开 Issue 中贴出可利用的攻击细节、真实凭证或资金相关信息；
- 按 [SECURITY.md](SECURITY.md) 私下报告；
- 修复安全问题时，测试应证明旧行为会被拒绝、新行为仍然 fail closed。

## 许可证

提交贡献即表示你同意以 [MIT License](LICENSE) 授权你的贡献。若引入第三方代码，请确认许可证兼容并在 PR 中明确标注来源和许可证。
