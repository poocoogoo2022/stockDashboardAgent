import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { deepSeekChildEnv, readDeepSeekConfig } from './deepseek-config.js';
import { collectEvidence } from './evidence.js';
import { UserError } from './market.js';
import type { Snapshot } from './market.js';

const toolNames = ['mcp__stock__market_overview', 'mcp__stock__get_quote'];
const fixtureFallback = '请改用离线 dashboard 或 quote。';
const permanentErrors = new Set(['authentication_failed', 'billing_error', 'invalid_request', 'model_not_found']);

function mcpResult(read: () => unknown) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(read()) }] };
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    return { content: [{ type: 'text' as const, text: err.message }], isError: true };
  }
}

function describeFailure(code: string | undefined, fallback: string): string {
  switch (code) {
    case 'authentication_failed': return 'DeepSeek 鉴权失败，请检查 DEEPSEEK_API_KEY。';
    case 'billing_error': return 'DeepSeek 计费异常，请检查账户额度。';
    case 'rate_limit': return 'DeepSeek 请求受限，请稍后重试。';
    case 'invalid_request':
    case 'model_not_found': return `DeepSeek 拒绝请求，请检查模型与接口兼容性。${fallback}`;
    case 'error_max_turns': return `已达到 Agent 轮次上限。${fallback}`;
    default: return `DeepSeek 查询未正常结束。${fallback}`;
  }
}

type StartSession = (input: Parameters<typeof query>[0]) => AsyncIterable<SDKMessage> & { close(): void };

export async function runDeepSeek(
  question: string,
  snapshot: Snapshot,
  startSession: StartSession = query,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const config = readDeepSeekConfig(hostEnv);
  const evidence = collectEvidence(snapshot);
  const live = snapshot.mode === 'live';
  const fallback = live ? '请改用 dashboard 或 quote 查看实盘快照。' : fixtureFallback;
  const pool = live ? '自选池' : '演示自选池';
  const marketHint = live
    ? '数据来自 AKShare 的东方财富盘口快照；数据源没有提供行情时间戳，采集时间不是交易所行情时间。非交易时段显示的是最近一次快照。'
    : '数据均为合成演示，不是实时行情。';
  const stock = createSdkMcpServer({
    name: 'stock',
    alwaysLoad: true,
    tools: [
      tool('market_overview', `返回${pool}的上涨、下跌、持平家数。不是沪深全市场。`, {},
        async () => mcpResult(evidence.getOverview)),
      tool('get_quote', `查询${pool}中的一只标的。参数为六位证券代码或带 .SH/.SZ 后缀的代码。`, { symbol: z.string() },
        async ({ symbol }) => mcpResult(() => evidence.getQuote(symbol))),
    ],
  });

  const workDir = await mkdtemp(join(tmpdir(), 'stock-dashboard-agent-'));
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 90_000);
  let session: ReturnType<StartSession> | undefined;
  let attemptedForbiddenTool = false;
  let assistantError: string | undefined;
  try {
    session = startSession({
      // Prefix the question so a user's leading slash isn't interpreted as a local SDK command.
      prompt: `用户的行情问题：${question}`,
      options: {
        model: config.model,
        cwd: workDir,
        env: deepSeekChildEnv(config, workDir, hostEnv),
        abortController,
        maxTurns: 4,
        tools: [],
        allowedTools: toolNames,
        permissionMode: 'default',
        permissionPrompts: 'none',
        hooks: { PreToolUse: [{ hooks: [async (event) => {
          if (event.hook_event_name === 'PreToolUse' && !toolNames.includes(event.tool_name)) {
            attemptedForbiddenTool = true;
            return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } };
          }
          return {};
        }] }] },
        mcpServers: { stock },
        strictMcpConfig: true,
        settingSources: [],
        persistSession: false,
        systemPrompt: [
          `你是只读的 A 股${pool}助手。只处理自选池概览、按代码查询单股行情。`,
          '对支持的问题必须使用 MCP 工具。自选池规模、涨跌家数用 market_overview；明确代码的价格或涨跌幅用 get_quote。',
          '对池外或不支持的问题不要换成别的标的或查询范围。不要调用其他工具。',
          `${marketHint}不要推测涨跌原因或提供交易建议。`,
        ].join('\n'),
        stderr: () => {}, // Raw provider errors can contain configuration or prompt contents.
      },
    });
    for await (const message of session) {
      // The SDK retries 401/402/400 with backoff until the deadline; these never recover, so stop now.
      if (message.type === 'system' && message.subtype === 'api_retry' && permanentErrors.has(message.error)) {
        throw new UserError(describeFailure(message.error, fallback));
      }
      if (message.type === 'assistant') {
        if (message.error) assistantError = message.error;
        if (message.message.content.some((block) =>
          block.type === 'server_tool_use' || (block.type === 'tool_use' && !toolNames.includes(block.name)))) {
          attemptedForbiddenTool = true;
        }
      }
      if (message.type !== 'result') continue;
      if (abortController.signal.aborted) break;
      if (attemptedForbiddenTool || message.permission_denials.length > 0) {
        throw new UserError(`Agent 尝试调用未获授权的工具，已停止。${fallback}`);
      }
      if (message.subtype !== 'success' || message.is_error || message.stop_reason !== 'end_turn') {
        throw new UserError(describeFailure(assistantError ?? message.subtype, fallback));
      }
      return evidence.render();
    }
  } catch (err) {
    if (abortController.signal.aborted) throw new UserError(`DeepSeek 查询超时。${fallback}`);
    if (err instanceof UserError) throw err;
    throw new UserError(describeFailure(assistantError, fallback));
  } finally {
    clearTimeout(timer);
    session?.close();
    await rm(workDir, { recursive: true, force: true });
  }
  throw new UserError(abortController.signal.aborted ? `DeepSeek 查询超时。${fallback}` : describeFailure(assistantError, fallback));
}
