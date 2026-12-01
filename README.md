# stockDashboardAgent · A 股看盘助手

用 TypeScript 实现的只读 CLI。Claude Agent SDK 负责 Agent 循环，DeepSeek 负责理解中文问题和选择工具；行情数字由本地程序计算。**默认使用合成演示行情（离线）；`--live` 可读取 AKShare 的东方财富盘口快照。不下单。**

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

**验证状态：**离线 CLI 已验证；2026-11-23 用 `deepseek-flash` 跑通概览、单股查询、未收录标的和无效 Key 等场景。2026-12-01 用 AKShare 1.20.65 验证 `--live`：成功取到真实报价与名称，同一时刻其余标的因接口限流被明示排除（部分成功）。`ask` 仍属实验性，问题理解靠模型；示例默认使用合成数据，不构成投资建议。

## 实盘行情（`--live`，AKShare）

默认使用合成演示数据。加 `--live` 后，程序调用 Python 脚本，通过 [AKShare](https://akshare.akfamily.xyz/) 封装接口读取东方财富盘口快照。需要：

```bash
python3 -m venv .venv && .venv/bin/pip install akshare   # 建议使用虚拟环境
export AKSHARE_PYTHON=$PWD/.venv/bin/python              # 已装 akshare 的解释器；默认使用 python3
export WATCHLIST=600000.SH,000001.SZ,600519.SH   # 最多 30 只，必须带 .SH / .SZ
npm start -- dashboard --live
npm start -- quote 000001.SZ --live
node --env-file=.env dist/src/main.js ask --live "自选池涨跌家数？"
```

输出的口径：

- **来源是东方财富盘口快照，源没有提供行情时间戳**，所以显示的是“采集时间”，不是交易所行情时间。程序不会把它写成行情时点。
- 交易时段按上海时间 09:30–11:30、13:00–15:00 判断，并尽量用 AKShare 交易日历核对；日历取不到时会标注“未校验交易日历”。非交易时段显示的是最近一次快照，并在输出中说明。
- 某只标的取数失败时，其余标的照常展示，失败的标的会在“未纳入”一行列出，不计入涨跌家数。全部失败时直接报错，不回退到合成数据。
- 东方财富按 IP 限流。限流时提示约 5 分钟后再试；反复重试可能延长到 40 分钟以上，程序不会自动重试。限流只影响实盘模式，合成模式不联网。
- `--live` 只读取行情，不做选股信号或交易建议。

AKShare 封装的是公开网页数据，再分发和商用条款尚未核实；本项目按个人研究用途设计，不附带、不转发行情数据。第三方接口可能变更，取数失败时请以程序报错为准。

## 开发与许可

```bash
npm run typecheck
npm test
```

`src/market.ts` 定义行情口径、计算和输出；`src/fixture.ts` 提供合成快照；`src/deepseek.ts` 集成 Claude Agent SDK；`test/` 包含不调用外部模型的自动化测试。项目遵循 [MIT](LICENSE)；第三方 SDK、模型服务及未来接入的行情数据适用各自许可和使用条款。
