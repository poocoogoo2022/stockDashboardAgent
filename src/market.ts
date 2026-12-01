export class UserError extends Error {}

export interface Quote {
  readonly symbol: string;
  readonly name: string;
  readonly lastFen: number;
  readonly previousCloseFen: number;
}

export interface ExcludedSymbol {
  readonly symbol: string;
  readonly reason: string;
}

export interface Snapshot {
  readonly mode: 'fixture' | 'live';
  readonly source: string;
  readonly quoteAt: string;
  /** `source` when quoteAt came from the data source; `observed` when it is only the collection time. */
  readonly timestampKind: 'source' | 'observed';
  readonly session?: 'open' | 'closed';
  /** null when the trading calendar could not be checked. */
  readonly tradingDay?: boolean | null;
  readonly calendarChecked?: boolean;
  readonly excluded?: readonly ExcludedSymbol[];
  readonly quotes: readonly Quote[];
}

export interface QuoteProvider {
  getSnapshot(): Promise<Snapshot>;
}

const fullSymbol = /^\d{6}\.(SH|SZ)$/;
const userSymbol = /^\d{6}(\.(SH|SZ))?$/;

function validQuoteTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return false;
  const date = value.slice(0, 10);
  // Date.parse silently rolls e.g. February 30 into March.
  return new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

export function validateSnapshot(snapshot: Snapshot): Snapshot {
  if (!snapshot.source.trim() || !validQuoteTime(snapshot.quoteAt) || snapshot.quotes.length === 0) {
    throw new UserError('行情快照缺少来源、时区明确的时间或报价。');
  }
  const symbols = new Set<string>();
  for (const row of snapshot.quotes) {
    if (!fullSymbol.test(row.symbol) || !row.name.trim() || symbols.has(row.symbol) ||
        !Number.isSafeInteger(row.lastFen) || row.lastFen <= 0 ||
        !Number.isSafeInteger(row.previousCloseFen) || row.previousCloseFen <= 0) {
      throw new UserError('行情快照包含无效报价或重复证券。');
    }
    symbols.add(row.symbol);
  }
  return snapshot;
}

export function lookupQuote(snapshot: Snapshot, code: string): Quote {
  const symbol = code.trim().toUpperCase();
  if (!userSymbol.test(symbol)) {
    throw new UserError('证券代码格式无效；请使用六位代码，或指定 .SH / .SZ 后缀。');
  }
  const matches = snapshot.quotes.filter((row) =>
    symbol.includes('.') ? row.symbol === symbol : row.symbol.slice(0, 6) === symbol);
  if (matches.length > 1) throw new UserError('代码匹配多个证券；请注明市场后缀。');
  const quote = matches[0];
  if (!quote) {
    const excluded = snapshot.excluded?.find((row) =>
      symbol.includes('.') ? row.symbol === symbol : row.symbol.slice(0, 6) === symbol);
    if (excluded) throw new UserError(`自选池中的 ${excluded.symbol} 本次未能取得行情（${excluded.reason}）。`);
    throw new UserError('自选池未收录该证券。');
  }
  return quote;
}

export function changePercent(quote: Quote): number {
  return (quote.lastFen - quote.previousCloseFen) / quote.previousCloseFen * 100;
}

export function breadth(snapshot: Snapshot): { up: number; down: number; flat: number } {
  const result = { up: 0, down: 0, flat: 0 };
  for (const quote of snapshot.quotes) {
    if (quote.lastFen > quote.previousCloseFen) result.up++;
    else if (quote.lastFen < quote.previousCloseFen) result.down++;
    else result.flat++;
  }
  return result;
}

const shanghaiClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
});

function formatQuote(quote: Quote): string {
  const percent = changePercent(quote);
  const change = `${percent > 0 ? '+' : ''}${percent.toFixed(2)}%`;
  return `${quote.symbol} ${quote.name} | 现价 ${(quote.lastFen / 100).toFixed(2)} 元 | ` +
    `前收 ${(quote.previousCloseFen / 100).toFixed(2)} 元 | 涨跌幅 ${change}`;
}

function sessionLabel(snapshot: Snapshot): string | undefined {
  if (!snapshot.session) return undefined;
  const unchecked = snapshot.calendarChecked === false;
  if (snapshot.session === 'open') return unchecked ? '交易时段内（未校验交易日历）' : '交易时段内';
  if (snapshot.tradingDay === false) return '非交易日，价格为最近收盘快照';
  return unchecked ? '非交易时段，价格为最近一次快照（未校验交易日历）' : '非交易时段，价格为最近一次快照';
}

function excludedLabel(snapshot: Snapshot): string | undefined {
  if (!snapshot.excluded?.length) return undefined;
  return `未纳入：${snapshot.excluded.map((row) => `${row.symbol}（${row.reason}）`).join('、')}`;
}

export function renderHeader(snapshot: Snapshot): string {
  if (snapshot.mode === 'fixture') {
    return '[合成演示 · 非实时 · 不构成投资建议]\n' +
      `来源：${snapshot.source} | 行情时间：${shanghaiClock.format(new Date(snapshot.quoteAt))} (Asia/Shanghai)`;
  }
  const timeLabel = snapshot.timestampKind === 'source' ? '行情时间' : '采集时间（数据源未提供行情时间戳）';
  return [
    '[实盘快照 · 仅供参考 · 不构成投资建议]',
    `来源：${snapshot.source} | ${timeLabel}：${shanghaiClock.format(new Date(snapshot.quoteAt))} (Asia/Shanghai)`,
    ...(sessionLabel(snapshot) ? [`时段：${sessionLabel(snapshot)}`] : []),
  ].join('\n');
}

export function renderMarket(snapshot: Snapshot): string {
  const { up, down, flat } = breadth(snapshot);
  const label = snapshot.mode === 'fixture' ? '演示自选池' : '自选池';
  const skipped = snapshot.excluded?.length ? `（另有 ${snapshot.excluded.length} 只未取得）` : '';
  return [
    `${label} ${snapshot.quotes.length} 只${skipped} | 上涨 ${up} | 下跌 ${down} | 持平 ${flat}`,
    ...(excludedLabel(snapshot) ? [excludedLabel(snapshot) as string] : []),
    ...snapshot.quotes.map(formatQuote),
  ].join('\n');
}

export { formatQuote as renderQuote };
