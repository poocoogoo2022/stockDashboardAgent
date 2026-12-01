import assert from 'node:assert/strict';
import test from 'node:test';
import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { deepSeekChildEnv, readDeepSeekConfig } from '../src/deepseek-config.js';
import { runDeepSeek } from '../src/deepseek.js';
import { fixtureSnapshot } from '../src/fixture.js';

const mockEnv = { DEEPSEEK_API_KEY: 'test-only', ANTHROPIC_API_KEY: 'do-not-inherit' };
type StartSession = NonNullable<Parameters<typeof runDeepSeek>[2]>;
type QueryOptions = NonNullable<Parameters<StartSession>[0]['options']>;
type Success = Extract<SDKResultMessage, { subtype: 'success' }>;

function result(overrides: Partial<Success> = {}): Success {
  return {
    type: 'result', subtype: 'success', uuid: 'aaaabbbb-0000-0000-0000-000000000000', session_id: 'offline',
    duration_ms: 1, duration_api_ms: 1, is_error: false, num_turns: 2, stop_reason: 'end_turn',
    result: '这段模型文本不应该渲染', total_cost_usd: 0, modelUsage: {}, permission_denials: [],
    // Only fields read by runDeepSeek matter; usage shape changes across SDK releases.
    usage: {} as Success['usage'],
    ...overrides,
  };
}

function startWith(run: (options: QueryOptions) => AsyncGenerator<SDKMessage>): StartSession {
  return ({ options = {} }) => ({
    [Symbol.asyncIterator]: () => run(options),
    close() {},
  });
}

async function withMcp(options: QueryOptions, call: (client: Client) => Promise<void>) {
  const stock = options.mcpServers?.stock;
  assert.ok(stock && stock.type === 'sdk' && 'instance' in stock);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'offline-test', version: '1.0.0' });
  await stock.instance.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    await call(client);
  } finally {
    await client.close();
    await stock.instance.close();
  }
}

test('DeepSeek config requires its own key and restricts child process credentials and routing', async () => {
  assert.throws(() => readDeepSeekConfig({ ANTHROPIC_API_KEY: 'wrong-provider' }), /DEEPSEEK_API_KEY/);
  assert.throws(() => readDeepSeekConfig({ ...mockEnv, DEEPSEEK_MODEL: 'claude-other' }), /DEEPSEEK_MODEL/);
  const config = readDeepSeekConfig(mockEnv);
  const env = deepSeekChildEnv(config, '/isolated', { ...mockEnv, HTTPS_PROXY: 'not-inherited' });
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'test-only');
  assert.equal(env.ANTHROPIC_MODEL, 'deepseek-flash');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/isolated');
  assert.ok(!('ANTHROPIC_API_KEY' in env) && !('HTTPS_PROXY' in env));
  await assert.rejects(runDeepSeek('行情？', fixtureSnapshot, () => assert.fail('must not start SDK'), {}), /DEEPSEEK_API_KEY/);
});

test('in-process MCP tools return facts; SDK result text is not printed', async () => {
  const start = startWith(async function* (options) {
    assert.deepEqual(options.tools, []);
    assert.deepEqual(options.allowedTools, ['mcp__stock__market_overview', 'mcp__stock__get_quote']);
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.strictMcpConfig, true);
    assert.equal(options.persistSession, false);
    await withMcp(options, async (client) => {
      const tools = await client.listTools();
      assert.deepEqual(tools.tools.map(({ name }) => name).sort(), ['get_quote', 'market_overview']);
      const found = await client.callTool({ name: 'get_quote', arguments: { symbol: '600000.SH' } });
      assert.notEqual(found.isError, true);
      assert.match(JSON.stringify(found.content), /lastFen.*1028/);
      const missing = await client.callTool({ name: 'get_quote', arguments: { symbol: '999999.SH' } });
      assert.equal(missing.isError, true);
    });
    yield result();
  });
  const text = await runDeepSeek('600000.SH 现价？', fixtureSnapshot, start, mockEnv);
  assert.match(text, /现价 10\.28 元/);
  assert.match(text, /部分工具查询/);
  assert.doesNotMatch(text, /模型文本/);
});

test('no tool work means no market output even on successful SDK completion', async () => {
  const start = startWith(async function* () { yield result(); });
  await assert.rejects(runDeepSeek('你自己编个价格', fixtureSnapshot, start, mockEnv), /未取得可核对/);
});

test('SDK stop and permission denials suppress even valid overview evidence', async () => {
  const scenarios: [Partial<Success>, RegExp][] = [
    [{ stop_reason: 'max_tokens' }, /未正常结束/],
    [{ permission_denials: [{ tool_input: {}, tool_name: 'Bash', tool_use_id: 'denied' }] }, /未获授权/],
  ];
  for (const [overrides, expected] of scenarios) {
    const start = startWith(async function* (options) {
      await withMcp(options, async (client) => {
        const overview = await client.callTool({ name: 'market_overview', arguments: {} });
        assert.notEqual(overview.isError, true);
      });
      yield result(overrides);
    });
    await assert.rejects(runDeepSeek('概览', fixtureSnapshot, start, mockEnv), expected);
  }
});

test('aborted sessions close and surface a timeout without leaking raw SDK errors', async () => {
  let closed = false;
  const start: StartSession = ({ options }) => ({
    async *[Symbol.asyncIterator]() {
      options?.abortController?.abort();
      throw new Error('raw credential string');
    },
    close() { closed = true; },
  });
  await assert.rejects(runDeepSeek('概览', fixtureSnapshot, start, mockEnv), /查询超时/);
  assert.equal(closed, true);
});

test('non-recoverable API retries stop immediately with a specific message', async () => {
  let closed = false;
  const start: StartSession = () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500,
        error_status: 401, error: 'authentication_failed', uuid: 'aaaabbbb-0000-0000-0000-000000000001', session_id: 'offline' } as SDKMessage;
      assert.fail('must stop before further retries');
    },
    close() { closed = true; },
  });
  await assert.rejects(runDeepSeek('概览', fixtureSnapshot, start, mockEnv), /鉴权失败/);
  assert.equal(closed, true);
});

test('live mode describes real snapshot provenance instead of synthetic data', async () => {
  const liveSnapshot = {
    ...fixtureSnapshot,
    mode: 'live' as const,
    source: 'akshare / 东方财富盘口快照',
    timestampKind: 'observed' as const,
    session: 'closed' as const,
    tradingDay: false,
    calendarChecked: true,
  };
  let prompt = '';
  const start = startWith(async function* (options) {
    prompt = String(options.systemPrompt);
    const stock = options.mcpServers?.stock;
    assert.ok(stock && stock.type === 'sdk' && 'instance' in stock);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'offline-test', version: '1.0.0' });
    await stock.instance.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      const overview = await client.callTool({ name: 'market_overview', arguments: {} });
      const first = (overview.content as Array<{ text: string }>)[0] as { text: string };
      assert.equal(JSON.parse(first.text).session, 'closed');
    } finally {
      await client.close();
      await stock.instance.close();
    }
    yield result();
  });
  const text = await runDeepSeek('自选池概览', liveSnapshot, start, mockEnv);
  assert.match(prompt, /东方财富盘口快照/);
  assert.match(prompt, /非交易时段/);
  assert.doesNotMatch(prompt, /合成演示/);
  assert.match(text, /实盘快照/);
  assert.match(text, /非交易日，价格为最近收盘快照/);
});
