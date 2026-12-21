# Examples

这些文件是**合成示例**，用于说明格式和本地演示，不代表真实卖方或已部署服务。

## 文件

- `policy.testnet.json`：Kite Testnet `pieUSD` 策略示例。
  - `payer` 和 `allowedPayees` 是占位地址，**使用前必须替换成你的钱包与目标收款方**；
  - `allowedResourceHosts` 为 `api.example.com`，与示例 challenge 对应；
  - 单笔上限 `0.005 pieUSD`，日预算 `0.01 pieUSD`，月预算 `0.05 pieUSD`。
- `challenge.testnet.json`：合成 402 报价，金额 `0.001 pieUSD`，收款方 `0x2222...`。
- `demo.ts`：本地演示脚本，生成一次性测试钱包并签署测试授权；不访问 RPC、不广播交易。
- `smoke-testnet.ts`：真实 Kite Testnet RPC 的只读 chain id / block number 检查。

## 运行

```bash
npm run demo
npm run smoke:testnet
```

或只检查示例报价：

```bash
npm run build
node dist/cli.js inspect --challenge examples/challenge.testnet.json
node dist/cli.js check \
  --challenge examples/challenge.testnet.json \
  --policy examples/policy.testnet.json \
  --ledger var/example-ledger.jsonl
```

上面的 `check` 没有付款签名，只会验证报价在策略下是否存在可接受选项；因为策略包含预算，所以必须传 `--ledger`。即使账本文件当前不存在，工具也会按空账本读取。

## 不要这样做

- 不要在示例文件中写入真实付款地址/收款方后，又误以为它仍是公开的示例；
- 不要把 `payment.json`、`ledger.jsonl` 或 `var/` 提交到 Git；
- 不要把 demo 的不发送结果当作真实结算；
- 不要为了测试真实资金而向这些占位地址转账。
