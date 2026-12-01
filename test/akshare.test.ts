import assert from 'node:assert/strict';
import test from 'node:test';
import { AkshareProvider, inTradingSession } from '../src/akshare.js';
import type { HelperResult, HelperRunner } from '../src/akshare.js';
import { renderHeader, renderMarket, lookupQuote } from '../src/market.js';
import { parseWatchlist } from '../src/watchlist.js';

const now = () => new Date('2026-12-01T02:20:00Z'); // 10:20 CST, Tuesday

function payload(overrides: Record<string, unknown> = {}) {
  return {
    collectedAt: '2026-12-01T10:19:10.054+08:00',
    calendarChecked: true,
    tradingDay: true,
    quotes: [
      { symbol: '600000.SH', name: '浦发银行', lastPrice: 10.28, previousClose: 10 },
      { symbol: '000001.SZ', name: '000001', lastPrice: 10.89, previousClose: 11 },
    ],
    failures: [],
    ...overrides,
  };
}

function runnerWith(body: unknown, result: Partial<HelperResult> = {}): HelperRunner {
  return async () => ({
    stdout: typeof body === 'string' ? body : JSON.stringify(body),
    stderr: '', code: 0, timedOut: false, ...result,
  });
}

function provider(runHelper: HelperRunner, symbols = ['600000.SH', '000001.SZ']) {
  return new AkshareProvider({ symbols, runHelper, now });
}

test('watchlist requires explicit suffixes, unique symbols and a size limit', () => {
  assert.deepEqual(parseWatchlist(' 600000.sh, 000001.SZ，600519.SH '), ['600000.SH', '000001.SZ', '600519.SH']);
  assert.throws(() => parseWatchlist(undefined), /WATCHLIST/);
  assert.throws(() => parseWatchlist(' , '), /WATCHLIST/);
  assert.throws(() => parseWatchlist('600000'), /无效/);
  assert.throws(() => parseWatchlist('600000.BJ'), /无效/);
  assert.throws(() => parseWatchlist('600000.SH,600000.SH'), /重复/);
  assert.throws(() => parseWatchlist(Array.from({ length: 31 }, (_, i) => `${String(i).padStart(6, '0')}.SZ`).join(',')), /最多/);
});

test('live snapshot converts prices to fen and labels observed time', async () => {
  let args: readonly string[] = [];
  const live = provider(async (received) => {
    args = received;
    return { stdout: JSON.stringify(payload()), stderr: '', code: 0, timedOut: false };
  });
  const snapshot = await live.getSnapshot();
  assert.match(args[0] ?? '', /akshare_quotes\.py$/);
  assert.deepEqual(args.slice(1), ['--symbols', '600000.SH,000001.SZ']);
  assert.equal(snapshot.mode, 'live');
  assert.equal(snapshot.timestampKind, 'observed');
  assert.equal(snapshot.session, 'open');
  assert.equal(snapshot.quotes[0]?.lastFen, 1028);
  assert.equal(snapshot.quotes[1]?.previousCloseFen, 1100);
  const header = renderHeader(snapshot);
  assert.match(header, /实盘快照/);
  assert.match(header, /采集时间（数据源未提供行情时间戳）/);
  assert.match(header, /交易时段内/);
  assert.doesNotMatch(header, /合成演示/);
  assert.match(renderMarket(snapshot), /自选池 2 只 \| 上涨 1 \| 下跌 1 \| 持平 0/);
});

test('closed sessions state why prices are not current', async () => {
  const holiday = await provider(runnerWith(payload({ tradingDay: false, calendarChecked: true }))).getSnapshot();
  assert.equal(holiday.session, 'closed');
  assert.match(renderHeader(holiday), /非交易日，价格为最近收盘快照/);

  const weekendUnknownCalendar = await new AkshareProvider({
    symbols: ['600000.SH', '000001.SZ'],
    runHelper: runnerWith(payload({
      collectedAt: '2026-12-05T10:00:00.000+08:00', calendarChecked: false, tradingDay: null,
    })),
    now: () => new Date('2026-12-05T02:20:00Z'),
  }).getSnapshot();
  assert.equal(weekendUnknownCalendar.session, 'closed');
  assert.match(renderHeader(weekendUnknownCalendar), /未校验交易日历/);
});

test('trading-session helper follows Shanghai hours and weekdays', () => {
  assert.equal(inTradingSession(new Date('2026-12-01T09:29:59+08:00')), false);
  assert.equal(inTradingSession(new Date('2026-12-01T09:30:00+08:00')), true);
  assert.equal(inTradingSession(new Date('2026-12-01T11:29:59+08:00')), true);
  assert.equal(inTradingSession(new Date('2026-12-01T11:30:00+08:00')), false);
  assert.equal(inTradingSession(new Date('2026-12-01T13:00:00+08:00')), true);
  assert.equal(inTradingSession(new Date('2026-12-01T15:00:00+08:00')), false);
  assert.equal(inTradingSession(new Date('2026-12-05T10:00:00+08:00')), false);
});

test('partial failures are listed, excluded from breadth, and named when queried', async () => {
  const snapshot = await provider(runnerWith(payload({
    quotes: [{ symbol: '600000.SH', name: '浦发银行', lastPrice: 10.28, previousClose: 10 }],
    failures: [{ symbol: '000001.SZ', message: 'Push2RateLimitError: 被临时限流' }],
  }))).getSnapshot();
  assert.deepEqual(snapshot.excluded, [{ symbol: '000001.SZ', reason: '接口限流，稍后再试' }]);
  assert.match(renderMarket(snapshot), /未纳入：000001\.SZ（接口限流，稍后再试）/);
  assert.match(renderMarket(snapshot), /（另有 1 只未取得）/);
  assert.doesNotMatch(renderHeader(snapshot), /未纳入/);
  assert.throws(() => lookupQuote(snapshot, '000001'), /本次未能取得行情/);
});

test('missing and unexpected quotes are handled strictly', async () => {
  const missing = await provider(runnerWith(payload({ quotes: [{ symbol: '600000.SH', name: '浦发银行', lastPrice: 10.28, previousClose: 10 }] }))).getSnapshot();
  assert.deepEqual(missing.excluded, [{ symbol: '000001.SZ', reason: '数据源未返回该标的' }]);

  await assert.rejects(provider(runnerWith(payload({ quotes: [{ symbol: '999999.SH', name: 'x', lastPrice: 1, previousClose: 1 }] }))).getSnapshot(), /自选池以外/);
  const invalidPrice = await provider(runnerWith(payload({
    quotes: [
      { symbol: '600000.SH', name: 'x', lastPrice: '-', previousClose: 10 },
      { symbol: '000001.SZ', name: 'y', lastPrice: 10, previousClose: 11 },
    ],
  })), ['600000.SH', '000001.SZ', '600519.SH']).getSnapshot();
  assert.deepEqual(invalidPrice.excluded?.map((row) => row.symbol).sort(), ['600000.SH', '600519.SH']);
  assert.deepEqual(invalidPrice.quotes.map((row) => row.symbol), ['000001.SZ']);
});

test('total failure, rate limiting, bad output and process errors are actionable', async () => {
  await assert.rejects(provider(runnerWith(payload({
    quotes: [], failures: [{ symbol: '600000.SH', message: 'Push2RateLimitError' }, { symbol: '000001.SZ', message: 'Push2RateLimitError' }],
  }))).getSnapshot(), /限流.*5 分钟/);
  await assert.rejects(provider(runnerWith(payload({ quotes: [], failures: [{ symbol: '600000.SH', message: 'ValueError: no fields' }] }))).getSnapshot(), /未取得任何自选池行情/);
  await assert.rejects(provider(runnerWith('not json')).getSnapshot(), /无法解析/);
  await assert.rejects(provider(runnerWith(payload(), { code: 1, stderr: "ModuleNotFoundError: No module named 'akshare'" })).getSnapshot(), /未安装 akshare/);
  await assert.rejects(provider(runnerWith(payload(), { code: 1, stderr: 'boom' })).getSnapshot(), /执行失败/);
  await assert.rejects(provider(runnerWith(payload(), { timedOut: true })).getSnapshot(), /超时/);
  await assert.rejects(provider(async () => { throw Object.assign(new Error('spawn'), { code: 'ENOENT' }); }).getSnapshot(), /找不到 Python/);
});

test('snapshots without an offset clock or from the future are rejected', async () => {
  await assert.rejects(provider(runnerWith(payload({ collectedAt: '2026-12-01T10:19:10' }))).getSnapshot(), /时区的采集时间/);
  await assert.rejects(provider(runnerWith(payload({ collectedAt: '2026-12-01T12:00:00.000+08:00' }))).getSnapshot(), /时钟明显超前/);
});
