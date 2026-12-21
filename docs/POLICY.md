# 策略、预算与错误码

## 1. 策略文件

`--policy` 读取一个 JSON 对象。策略是**本地信任配置**：它由 Agent 的操作者维护，不来自 402 响应。

### 完整示例（Kite Testnet）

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

### 顶层字段

| 字段 | 必填 | 类型/范围 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `version` | 是 | 固定 `1` | — | 策略 schema 版本 |
| `payer` | 是 | 非零 EVM 地址 | — | 唯一允许签名的付款账户（checksum 会被规范化） |
| `allowedPayees` | 是 | 1–1000 个非零 EVM 地址 | — | 收款方白名单 |
| `allowedResourceHosts` | 否 | 1–100 个 hostname | 无（不检查） | 只允许这些 `resource.url` hostname；不支持 scheme、端口、路径或通配符 |
| `clockSkewSeconds` | 否 | 0–300 整数 | `30` | 允许的时钟偏差，影响 `validAfter`/`validBefore` 检查 |
| `limits` | 是 | 1–10 个 `<caip2>:<asset>` 条目 | — | 每个 Kite 网络/资产的限额；未知网络/非 canonical 资产会被拒绝 |

未知顶层字段会被拒绝，防止例如把 `dailyLimit` 拼错后「看起来生效、实际未生效」。

### `limits` 的 key 格式

```text
eip155:2366:0x7aB6f3ed87C42eF0aDb67Ed95090f8bF5240149e   # Mainnet USDC.e
eip155:2368:0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A   # Testnet pieUSD
```

`<caip2>` 必须精确为 `eip155:2366` 或 `eip155:2368`；`<asset>` 必须是该网络固定的 Kite 稳定币。不接受任意 ERC-20。这样避免为同一网络配置错误 token，导致 signer 使用错误 EIP-712 domain。

### 每个资产条目的字段

| 字段 | 必填 | 类型/范围 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `maxPerPayment` | 是 | 正 uint256 原子单位字符串 | — | 单笔上限；不是十进制 USD |
| `maxChallengeTimeoutSeconds` | 否 | 1–86400 整数 | `300` | 402 报价 `maxTimeoutSeconds` 上限 |
| `maxAuthorizationLifetimeSeconds` | 否 | 1–86400 整数 | `maxChallengeTimeoutSeconds` | 授权从当前时刻起允许的剩余有效期上限 |
| `budgets` | 否 | 最多 20 个预算对象 | `[]` | 日/月窗口总和限制 |

### 预算对象

| 字段 | 必填 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | 是 | `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`，全局唯一 | 报告和错误信息中的预算 ID |
| `window` | 是 | `day` 或 `month` | UTC 自然日/自然月 |
| `limit` | 是 | 正 uint256 原子单位字符串 | 窗口内 active 金额上限 |

预算窗口从 UTC 00:00 开始。`reserved` 和 `committed` 都占用预算，`released` 不占用；归属日期按**预占事件时间** `at` 计算，不按确认时间。

### 原子金额

所有 `amount`、`maxPerPayment`、`limit`、`validAfter`、`validBefore` 都使用**十进制字符串**的 token 最小单位：

- Testnet `pieUSD`：18 位小数，`1000000000000000` 表示 `0.001 pieUSD`；
- Mainnet `USDC.e`：6 位小数，`1000` 表示 `0.001 USDC.e`；
- 不得使用数字类型、科学计数法、符号或前导零（`"01"` 会被拒绝）；
- 值不能超过 uint256。

### 更新策略

- 修改策略会在下一次 `check`/`reserve` 生效，**不会**改变已有预占/已签名授权的有效性。
- 如果你调低预算或移除收款方，已经预占但尚未结算的记录仍在账本中，后续确认仍会完成链上核验；预算不会再接受新预占。
- 不要用自动生成、频繁改动的策略来绕过人工审核。高价值环境建议把策略文件纳入 Git 管理并经 Code Owner 审核。

## 2. 检查顺序和选择规则

对每个 `accepts` 项，候选评估按以下逻辑执行（细节见 `src/guard.ts`）：

1. scheme 是否为 `exact`；
2. network 是否为精确的 Kite CAIP-2；
3. asset 是否等于该网络 canonical 稳定币；
4. 策略是否包含对应 `limits` 条目；
5. payTo 是否为非零 EVM 地址并在白名单中；
6. `extra.name/version` 是否等于 canonical EIP-712 域；
7. 如果配置了主机白名单，`resource.url` hostname 是否允许；
8. challenge `maxTimeoutSeconds` 是否超过策略上限；
9. 金额是否超过单笔上限；
10. 对每个预算窗口计算 `used + amount`，是否超过 limit；
11. 若策略有预算但没有账本，`ledger_required`。

**没有** `payment` 时，选择第一个所有检查都通过的选项。

**有** `payment` 时：

- 先要求 `payment.accepted` 精确匹配 402 挑战中的某个选项；
- 只评估这个被签名选中的选项；
- 再运行 EIP-712 验签、payer/金额/收款方/有效期检查和 authorization key 查重。

即：即使另一个选项更便宜或已经通过策略，也不会把签名改绑到另一个选项。

## 3. 为什么所有字段都必须「精确一致」

x402 的授权一旦签名， facilitator 会按授权金额/收款方结算。只在 `check` 阶段验证策略不够；必须保证：

```text
payment.accepted.amount == authorization.value
payment.accepted.payTo  == authorization.to
payment.accepted.network == 固定 Kite EIP-712 域的 chainId 网络
payment.accepted.asset   == 固定 Kite token 域
payment.accepted.extra   == canonical EIP-712 name/version
authorization.from       == 策略 payer 且 == 签名恢复地址
```

任一不一致都会拒绝。`payment.resource.url` 和挑战的 `resource.url` 都存在但不同，也会产生 `resource_mismatch`。

## 4. 错误码

### 协议

| code | 出处 | 含义 |
| --- | --- | --- |
| `invalid_input` | 文件/header 解码 | 输入为空或无法处理 |
| `invalid_json` | 捕获文件 | 标称 JSON 但无法解析 |
| `invalid_header` | base64 头 | 非 canonical base64、超长、非 UTF-8 或非 JSON |
| `missing_header` | 捕获 | 抓包缺少所需 header |
| `unexpected_status` | 挑战捕获 | 状态不是 402 |
| `invalid_challenge` | 挑战结构 | `accepts`/字段/资源 URL/金额等格式错误 |
| `unsupported_x402_version` | 挑战或付款 | 不是 x402 v2 |
| `invalid_settlement_response` | 结算响应 | 结构、交易哈希、地址等不符合要求 |
| `settlement_not_successful` | 结算响应 | `success != true` |

### 策略与付款

| code | 含义 |
| --- | --- |
| `unsupported_scheme` | 不是 `exact` |
| `unsupported_network` | 不是 Kite Mainnet/Testnet |
| `unsupported_asset` | 不是对应网络的 canonical Kite 稳定币 |
| `asset_not_allowed` | 策略没有该网络/资产条目 |
| `invalid_payee` | payTo 不是非零 EVM 地址 |
| `payee_not_allowed` | payTo 不在白名单 |
| `asset_metadata_mismatch` | `/extra` 的 name/version 与 canonical 域不符 |
| `resource_host_not_allowed` | resource host 不在白名单，或缺少可用 resource |
| `challenge_timeout_exceeds_policy` | 报价超时超过策略上限 |
| `per_payment_limit_exceeded` | 金额超过 `maxPerPayment` |
| `budget_limit_exceeded` | 日/月预算将超限 |
| `ledger_required` | 策略含预算但没有账本 |
| `unsupported_payment_payload` | 不是 EIP-3009 `authorization` 载荷（如 Permit2） |
| `invalid_payment` | 付款载荷字段格式错误 |
| `invalid_payment_signature` | 签名格式、恢复、签名者或 high-s 等错误 |
| `payer_mismatch` | `from` 不等于策略 payer |
| `payment_network_mismatch` | accepted network 与固定网络不符 |
| `payment_asset_mismatch` | accepted asset 与固定 token 不符 |
| `payment_recipient_mismatch` | accepted payTo 与 authorization.to 不符 |
| `payment_amount_mismatch` | accepted amount 与 authorization.value 不符 |
| `payment_domain_mismatch` | accepted extra 与 canonical EIP-712 域不符 |
| `payment_expired` | `validBefore <= now` |
| `payment_not_yet_valid` | `validAfter > now + clockSkew` |
| `payment_lifetime_exceeds_policy` | 授权剩余有效期超过策略/挑战上限 |
| `invalid_authorization_window` | `validBefore <= validAfter` |
| `accepted_requirements_mismatch` | `payment.accepted` 不在挑战中 |
| `resource_mismatch` | payment 与 challenge 的 resource URL 不一致 |
| `authorization_already_reserved` | 同一授权 key 已预占 |
| `authorization_already_settled` | 同一授权 key 已核销 |
| `authorization_already_used` | 同一授权 key 已释放/使用过 |
| `no_acceptable_requirement` | 没有任何候选满足策略 |

### 账本与确认

| code | 含义 |
| --- | --- |
| `reservation_not_found` | 找不到 reservation id |
| `reservation_released` | 预占已释放，不能确认 |
| `reservation_already_settled` | 已由某笔交易核销 |
| `reservation_conflict` | 并发核销时发现不同交易 |
| `settlement_response_mismatch` | 结算响应的 tx/network/payer/amount 与预占不一致 |
| `verification_incomplete` | 核验结果缺少 blockNumber/confirmations |
| `chain_id_mismatch` | RPC chain id 与预占网络不一致 |
| `transaction_not_found` | RPC 查不到交易 |
| `transaction_pending` | 没有 receipt |
| `transaction_reverted` | receipt 状态 `0x0` |
| `transaction_status_invalid` | receipt 状态不是 `0x1`/`0x0` |
| `transaction_hash_mismatch` | RPC 返回的 hash 与查询不一致 |
| `transaction_block_mismatch` | 交易和 receipt 的区块号不一致 |
| `confirmations_insufficient` | 确认数不足 |
| `block_mismatch` | receipt 区块 hash 不是当前 canonical 区块 |
| `transaction_target_mismatch` | 交易目标不是 canonical token |
| `transfer_call_mismatch` | calldata 不是 EIP-3009 `transferWithAuthorization` |
| `authorization_mismatch` | calldata 中 from/to/value/有效期/nonce 与预占不一致 |
| `settlement_signature_mismatch` | calldata 中签名与预占保存的签名不一致 |
| `transfer_log_missing` | receipt 中没有匹配的 Transfer 日志 |
| `rpc_unavailable` | RPC 不可达/超时 |
| `rpc_http_error` | RPC HTTP 错误 |
| `rpc_error` | JSON-RPC error |
| `rpc_invalid_response` | RPC 返回结构错误 |
| `rpc_response_too_large` | RPC 响应超过 2 MiB 上限 |
| `unsupported_network` / `unsupported_asset` | 预占记录本身不符合 Kite canonical |
| `invalid_reservation` | 预占记录金额/有效期/签名格式非法 |

### 本地输入与账本

这些通常以 `InputError` 或 `LedgerError` 出现，CLI 退出码为 2：

`invalid_policy`、`file_not_found`、`not_a_file`、`file_too_large`、`invalid_utf8`、`invalid_json`、`invalid_rpc_url`、`missing_ledger`、`missing_transaction`、`missing_option`、`invalid_option`、`invalid_usage`、`unknown_command`、`invalid_network`、`invalid_tx_hash`、`invalid_min_confirmations`、`invalid_block_number`、`ledger_unreadable`、`ledger_unwritable`、`ledger_too_large`、`ledger_locked`、`ledger_lock_failed`、`invalid_ledger`。

## 5. 安全使用建议

1. 先从低额度、测试网和小白名单开始；不要一开始就给主网高额度。
2. `payer` 必须是实际签名的账户；不要把多个 Agent 的钱包混用同一策略/账本后误以为共享了全局预算。
3. 使用本工具产生 `check`/`reserve` 报告后再发送请求；不要把 `check` 当作 `reserve`，因为并发调用可能都通过只读检查。
4. 如果请求已经发出但结果不确定，不要直接 `release` 后重试；先在 Kite 上检查交易/授权状态。释放只是停止占用预算，不撤销授权。
5. 给 `confirm` 设置与你风险承受能力匹配的 `--min-confirmations`。
6. 使用自己的可信 RPC；`--rpc-url` 不是安全边界，chain id 校验只是防止连接错网。
7. 账本文件包含公开的支付信息，仍应限制本机文件权限；不要提交到 Git。
8. 不要把 `extra` 中的卖方展示字段（如 merchantName）当作安全字段；只有固定的 EIP-712 域和签名数据参与验证。
