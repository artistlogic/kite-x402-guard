# 部署、运行与排障

Kite x402 Guard 是**本地 CLI/库**，不是常驻服务。它需要部署在 Agent 所在的机器（或 Agent 可访问的同一文件系统命名空间）上，并与 Agent 共享策略文件和账本路径。没有端口需要暴露，也没有私钥需要托管。

## 1. 环境要求

- Node.js 22+（推荐当前 LTS；本次验证使用 Node 24）
- npm 10+
- 可选：Git，用于从源码安装
- 可选：一个可信的 Kite Mainnet/Testnet JSON-RPC 端点；不配置时使用内置默认值

不需要：数据库、Docker、钱包私钥、API key、Web 服务器或 facilitator 凭据。

## 2. 安装

### 从源码（推荐，当前版本未发布到 npm）

```bash
git clone https://github.com/artistlogic/kite-x402-guard.git
cd kite-x402-guard
npm ci
npm run build
node dist/cli.js --help
```

如果 Agent 的命令查找路径需要全局命令，可在受控环境中：

```bash
npm link
kite-x402-guard --help
```

### 发布到包仓库（可选）

当前版本没有发布 npm 包。仓库包含 `bin` 字段和 `dist/` 构建配置，维护者可以在完成审核和版本策略后执行 `npm pack` 验证打包内容，再按自己的发布流程发布。不要把未审核的本地构建冒充为已发布包。

## 3. 文件与目录

建议的运行目录：

```text
/opt/kite-x402-guard/        # 只读的程序目录（或 npm 安装目录）
/var/lib/kite-x402-guard/
  ├─ policy.json             # 本机策略（建议受控权限）
  ├─ ledger.jsonl            # 追加式账本
  └─ backup/                 # 账本备份
```

- 策略和账本路径由调用者通过 `--policy`、`--ledger` 显式提供。
- `LedgerStore` 会在账本父目录不存在时创建它；创建第一个账本事件时写文件。
- 账本同目录会临时创建 `<ledger>.lock/`；正常完成后删除。
- 不要把账本放在 NFS/共享盘并假设目录锁是跨主机事务；当前实现面向单机/单文件系统。
- 以低权限服务用户运行 Agent 与本工具；不要用 root/管理员账户长期运行。
- 账本包含公开的付款地址、nonce、签名和交易哈希，不包含私钥，但仍应限制为需要审计的用户可读。

### 备份与保留

- 备份必须是**一致性快照**：在 Agent 暂停写入时复制，或复制整个目录并接受可能有一个追加中的尾行；恢复前用 `report` 验证可读。
- 账本损坏（非法 JSON、非法状态）会直接报错，不会猜测修复。
- 长期运行应设置保留周期或归档策略；本版本没有自动压缩/轮转。
- 64 MiB 是单文件读取上限；到达上限前应归档。

## 4. `.env.example` 的使用

仓库的 `.env.example` 不含真实密钥，仅提供 RPC 与路径示例：

```bash
# Shell 示例；CLI 不会自动加载 .env
export KITE_TESTNET_RPC_URL="https://rpc-testnet.gokite.ai/"
export KITE_MAINNET_RPC_URL="https://rpc.gokite.ai/"
export KITE_X402_GUARD_LEDGER="./var/ledger.jsonl"
export KITE_X402_GUARD_POLICY="./examples/policy.testnet.json"

node dist/cli.js check \
  --challenge ./challenge.json \
  --policy "$KITE_X402_GUARD_POLICY" \
  --payment ./payment.json \
  --ledger "$KITE_X402_GUARD_LEDGER"
```

本项目不读取 `.env` 文件；使用你所在环境的秘密管理/配置系统设置 shell 变量即可。**永远不要把钱包私钥、助记词、GitHub token 或 RPC 认证凭据写入这个文件。**

## 5. 运行编排

一个稳妥的 Agent 执行顺序：

1. `inspect`：记录 402 报价摘要。
2. Agent 本地构造并签署 EIP-3009 授权。
3. `check`：确认策略、签名和预算；不写账本。
4. `reserve`：在同一锁内复核并预占，拿到 `reservationId`。
5. Agent 发送带 `PAYMENT-SIGNATURE` 的 HTTP 请求。
6. 收到 `PAYMENT-RESPONSE` 后，用 `confirm --response` 核验并核销；或者直接用 `--tx`。
7. 用 `report --policy` 对账。

**不要在 `reserve` 成功之前发送付费请求**。否则，另一个并发请求可能在同一预算窗口内绕开未预占的额度。

### 状态不确定时

| 情况 | 建议 |
| --- | --- |
| `check` 通过但还没 `reserve` | 直接丢弃/重新检查；未占用预算 |
| `reserve` 成功但 Agent 在发送前崩溃 | 预占保留；确认没有请求发出后再 `release` |
| 请求已发送但没收到响应 | 不要立即释放；检查 Kite 上是否已有结算交易或授权状态。可稍后用 `confirm --tx`，或在确定未结算后释放并用新 nonce 重试 |
| RPC 暂时不可用 | 预占保持 reserved；RPC 恢复后重试 `confirm`，不要盲目重签 |
| `PAYMENT-RESPONSE` 声称成功但 RPC 查不到 | 按未确认处理；可能是传播延迟、错误网络或虚假回执；检查 chain id、区块浏览器和确认数 |
| 确认后想复用同一 nonce | 不允许；必须生成新的授权 nonce |
| 释放后想重试 | 必须生成新的授权 nonce；释放不会撤销旧授权 |

## 6. RPC 配置

默认值来自 `src/networks.ts`：

- Kite Mainnet：`https://rpc.gokite.ai/`（chain id 2366）
- Kite Testnet：`https://rpc-testnet.gokite.ai/`（chain id 2368）

`confirm --rpc-url` 和 `rpc-check --rpc-url` 可以覆盖默认值。覆盖不会绕过安全校验：工具仍会校验 `eth_chainId` 是否与预占/请求的网络一致。

生产建议：

- 使用你信任的 RPC 或自建节点；
- 对超时、限流、日志和监控设置明确策略；
- 不要把 `--rpc-url` 暴露为不可信外部输入；
- 注意 RPC 返回的日志可能包含恶意文本；CLI 只将其作为拒绝消息的一部分打印，不应被当作指令执行。

## 7. 监控与审计

本版本没有内置 Prometheus/hosted metrics。可以从 `--json` 输出或无锁读取账本进行外部监控：

- `report --json` 中的 `counts`：观察长期未核销的 `reserved`；
- `budgets[].budgets[]`：观察 daily/monthly used 和 remaining；
- `reservations[].status` / `txHash`：审计状态；
- `rpc-check --json`：检查链 id 与区块高度（不是卖方健康度）；
- 退出码和稳定的 `reason`：驱动告警和重试逻辑。

需要关注：

- 长时间 `reserved`：可能说明 Agent 崩溃、请求未发送、RPC 不可用或确认流程缺失；
- 频繁 `authorization_already_*`：说明 Agent 重试时复用了授权，应改为新 nonce 或复用已保存的 reservation；
- 频繁 `ledger_locked`：说明本机并发写入异常或锁目录残留；
- 预算接近上限：需要人工扩大策略或停止 Agent。

不要自动删除账本文件来「修复」问题。先备份、确认原因、再按审计流程归档。

## 8. 并发与多副本

- 同一账本路径上的本机并发写入由目录锁串行化。
- 不建议多个容器/主机同时挂载同一 NFS 或共享卷后假设锁有效；当前没有跨机租约。
- 多个 Agent 实例应使用各自的账本，并明确每个实例的预算；或者等待后续共享存储适配器。
- `LedgerStore` 的锁超时默认 5 秒；stale 判定默认 60 秒。网络核验不持有锁，确认失败时预占保持原状。

## 9. 发布与 CI

`.github/workflows/ci.yml` 在 push/PR 上运行 Node 22/24 的 `npm ci`、typecheck、tests、build、demo 和 CLI help。发布前应至少：

1. 在干净 checkout 上 `npm ci && npm run check`；
2. 运行 `npm run demo`；
3. 在可信网络下运行 `npm run smoke:testnet`；
4. 在测试网用一笔小额真实结算验证 `confirm`；
5. 更新 `CHANGELOG.md` 和版本号；
6. 检查 `npm pack --dry-run` 不包含私钥、`.env`、账本或 `var/`。

当前仓库未包含自动发布 workflow；版本发布需维护者人工确认。

## 10. 排障

### `ledger_locked` / `ledger_lock_failed`

- 是否有另一个进程正在 `reserve`/`release`/`confirm`？
- 是否有异常退出留下的 `<ledger>.lock/`？超过 stale 时间后工具会自动清理；不要在仍有活跃写入时手动删除。
- 无法写入时检查磁盘权限、只读文件系统和 Antivirus/文件锁。

### `invalid_ledger`

账本中某一行不是合法 JSON，或事件状态不一致。先备份并定位行号；不要用空文件覆盖。可以用只读方式查看事件并恢复到最后一条已验证记录。

### `file_too_large`

输入文件超过 1 MiB。Challenge/付款载荷通常很小；确认是否拿错文件（例如把完整 HTTP 响应体/日志传给了 `--challenge`）。

### `chain_id_mismatch`

RPC 不是预占的 Kite 网络。检查 `--rpc-url`、代理/VPN、chain id。工具不会自动切换网络。

### `payment_expired` / `payment_not_yet_valid`

检查 Agent 钱包和运行主机的时间；必要时重新签名。不要通过调大 `clockSkewSeconds` 来掩盖时钟问题。

### `reservation_already_settled` / `transaction_not_found`

先确认交易哈希、链、确认数以及是否已经在别的操作中核销。不要用重复 `reserve` 重试。

### `npm run demo` / `npm run guard` 启动失败

- 确认 `npm ci` 完成且在仓库根目录；
- 确认 Node 版本；
- 构建后用 `node dist/cli.js` 排查是否与 tsx/esbuild 环境有关；
- CI 只依赖 Node 和 npm，不依赖本地钱包或 RPC。

## 11. 版本与升级

升级前：

1. 读取 [CHANGELOG.md](../CHANGELOG.md)；
2. 备份账本；
3. 在副本上运行 `npm run check`；
4. 如策略 schema、账本事件格式或 EIP-712 域发生变化，不要直接覆盖生产文件；
5. 保留旧版本二进制和账本备份，直到完成对账。

本项目的 `0.1.0` 是初始版本，升级路径将在后续版本中补充。
