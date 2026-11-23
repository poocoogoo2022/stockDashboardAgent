# stockDashboardAgent · A 股看盘助手

用 TypeScript 实现的只读 CLI。Claude Agent SDK 负责 Agent 循环，DeepSeek 负责理解中文问题和选择工具；行情数字由本地程序计算。**v0.1 只提供合成演示行情，不接实时数据，不下单。**

## 快速开始

需要 Node.js 24+ 和 npm。首次安装依赖需要联网，此后 `dashboard` 和 `quote` 均可离线运行，不需要 API Key。

```bash
npm ci
npm run build
npm start -- dashboard
npm start -- quote 600000.SH
```

示例输出节选：

```text
[合成演示 · 非实时 · 不构成投资建议]
来源：fixture | 行情时间：2026-01-05 10:30:00 (Asia/Shanghai)
演示自选池 3 只 | 上涨 1 | 下跌 1 | 持平 1
600000.SH 沪市样例 A | 现价 10.28 元 | 前收 10.00 元 | 涨跌幅 +2.80%
```

`quote` 支持裸六位代码（演示池内须唯一）或 `.SH` / `.SZ` 后缀；未知标的返回非零退出码。`npm start -- --help` 查看全部命令。

## 用 DeepSeek 提问（实验性）

1. 从 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 获取 API Key。
2. 复制 `.env.example` 为 `.env`，在本机填写 `DEEPSEEK_API_KEY`。`.env` 已被 Git 忽略，不要把 Key 粘贴到提交、Issue 或聊天中。
3. 在编译后运行：

```bash
node --env-file=.env dist/src/main.js ask "演示自选池里几只上涨、几只下跌？"
node --env-file=.env dist/src/main.js ask "600000.SH 在演示数据里的现价是多少？"
```

也可以在环境中设置 `DEEPSEEK_API_KEY` 后运行 `npm start -- ask "问题"`。`DEEPSEEK_MODEL` 默认是 `deepseek-flash`，可以改为 `deepseek-v4-pro`。SDK 子进程使用 DeepSeek 的 [Anthropic 兼容端点](https://api-docs.deepseek.com/guides/anthropic_api)，不需要 Anthropic Key，也不会自动切换模型供应商。

`ask` 会向 DeepSeek 发送问题和工具结果，可能产生费用；不要输入账户、持仓或个人信息。Agent 只开放概览与查询两个只读 MCP 工具。CLI 不输出模型生成的自由文本，仅展示实际查询到的证据；模型仍可能选错工具或标的，建议核对输出代码和范围。需要精确指定标的时，请直接用 `quote`。

**验证状态：**离线 CLI 已验证。真实 DeepSeek Key 下的 SDK 工具调用往返尚待验证；如 `ask` 失败，可继续用 `dashboard` / `quote`。示例始终使用合成数据，不构成投资建议。

## 开发与许可

```bash
npm run typecheck
npm test
```

`src/market.ts` 定义行情口径、计算和输出；`src/fixture.ts` 提供合成快照；`src/deepseek.ts` 集成 Claude Agent SDK；`test/` 包含不调用外部模型的自动化测试。项目遵循 [MIT](LICENSE)；第三方 SDK、模型服务及未来接入的行情数据适用各自许可和使用条款。
