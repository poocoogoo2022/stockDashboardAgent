import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from '../src/cli.js';
import { collectEvidence, MAX_TOOL_CALLS } from '../src/evidence.js';
import { fixtureSnapshot } from '../src/fixture.js';
import { breadth, changePercent, lookupQuote, validateSnapshot } from '../src/market.js';

const [up, down, flat] = fixtureSnapshot.quotes;

test('lookup normalizes code but does not guess unknown market or resolve ambiguous bare code', () => {
  assert.equal(lookupQuote(fixtureSnapshot, ' 600000.sh '), up);
  assert.equal(lookupQuote(fixtureSnapshot, '000001'), down);
  assert.throws(() => lookupQuote(fixtureSnapshot, '600000.SZ'), /未收录/);
  assert.throws(() => lookupQuote(fixtureSnapshot, '600000.BJ'), /格式无效/);
  assert.throws(() => lookupQuote({ ...fixtureSnapshot, quotes: [up, { ...up, symbol: '600000.SZ' }] }, '600000'), /多个证券/);
});

test('validates provenance and prices; rejects duplicate symbols', () => {
  assert.equal(validateSnapshot(fixtureSnapshot), fixtureSnapshot);
  for (const quoteAt of ['2026-02-30T00:00:00Z', '2026-01-01T08:00:00', 'not a date']) {
    assert.throws(() => validateSnapshot({ ...fixtureSnapshot, quoteAt }), /快照/);
  }
  for (const quotes of [[], [up, up], [{ ...up, lastFen: Number.NaN }], [{ ...up, previousCloseFen: 0 }]]) {
    assert.throws(() => validateSnapshot({ ...fixtureSnapshot, quotes }), /快照/);
  }
  assert.throws(() => validateSnapshot({ ...fixtureSnapshot, source: ' ' }), /来源/);
});

test('breadth classifies raw price changes independently of display rounding', () => {
  assert.equal(changePercent(up).toFixed(2), '2.80');
  assert.equal(changePercent(down), -1);
  assert.equal(changePercent(flat), 0);
  assert.deepEqual(breadth(fixtureSnapshot), { up: 1, down: 1, flat: 1 });
  const tinyRise = { ...flat, previousCloseFen: 200_000, lastFen: 200_001 };
  assert.equal(changePercent(tinyRise).toFixed(2), '0.00');
  assert.deepEqual(breadth({ ...fixtureSnapshot, quotes: [tinyRise] }), { up: 1, down: 0, flat: 0 });
});

test('deduplicates successful evidence, reports partial failures, limits accepted calls', () => {
  const evidence = collectEvidence(fixtureSnapshot);
  assert.throws(() => evidence.render(), /未取得/);
  assert.throws(() => evidence.getQuote('999999.SH'), /未收录/);
  for (let i = 1; i < MAX_TOOL_CALLS; i++) evidence.getQuote('600000');
  assert.throws(() => evidence.getOverview(), /上限/);
  const result = evidence.render();
  assert.equal(result.match(/600000\.SH/g)?.length, 1);
  assert.match(result, /部分工具查询/);
  assert.doesNotMatch(result, /演示自选池 3 只/);
});

test('offline commands render synthetic data with time and source; invalid requests fail cleanly', async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const options = {
    out: (line: string) => output.push(line),
    error: (line: string) => errors.push(line),
    ask: async () => assert.fail('must not invoke the agent'),
  };
  assert.equal(await runCli(['dashboard'], options), 0);
  assert.match(output[0] ?? '', /合成演示.*非实时/);
  assert.match(output[0] ?? '', /fixture.*2026-01-05 10:30:00 \(Asia\/Shanghai\)/);
  assert.match(output[0] ?? '', /上涨 1 \| 下跌 1 \| 持平 1/);
  assert.equal(await runCli(['quote', '600000'], options), 0);
  assert.match(output[1] ?? '', /现价 10\.28 元.*\+2\.80%/);
  assert.doesNotMatch(output[1] ?? '', /000001\.SZ/);
  assert.equal(await runCli(['quote', '999999'], options), 1);
  assert.equal(await runCli(['dashboard', 'unexpected'], options), 1);
  assert.equal(await runCli(['ask', 'x'.repeat(501)], options), 1);
  assert.deepEqual(errors.map((line) => /未收录|参数|500/.test(line)), [true, true, true]);
  assert.equal(output.length, 2);
});

test('--live uses the injected provider and rejects unknown flags', async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const liveSnapshot = {
    ...fixtureSnapshot,
    mode: 'live' as const,
    timestampKind: 'observed' as const,
    session: 'open' as const,
    tradingDay: true,
    calendarChecked: true,
  };
  let asked: 'fixture' | 'live' | undefined;
  const options = {
    out: (line: string) => output.push(line),
    error: (line: string) => errors.push(line),
    ask: async () => 'agent-output',
    provider: (live: boolean) => {
      asked = live ? 'live' : 'fixture';
      return { getSnapshot: async () => liveSnapshot };
    },
  };
  assert.equal(await runCli(['dashboard', '--live'], options), 0);
  assert.equal(asked, 'live');
  assert.match(output[0] ?? '', /实盘快照/);
  assert.equal(await runCli(['ask', '--live', '几只上涨？'], options), 0);
  assert.equal(output[1], 'agent-output');
  assert.equal(await runCli(['quote', '600000.SH', '--all'], options), 1);
  assert.match(errors[0] ?? '', /未知参数 --all/);
});
