export class UserError extends Error {}

export interface Quote {
  readonly symbol: string;
  readonly name: string;
  readonly lastFen: number;
  readonly previousCloseFen: number;
}

export interface Snapshot {
  readonly mode: 'fixture' | 'live';
  readonly source: string;
  readonly quoteAt: string;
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
  if (!quote) throw new UserError('演示自选池未收录该证券。');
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

export function renderHeader(snapshot: Snapshot): string {
  const label = snapshot.mode === 'fixture' ? '合成演示 · 非实时 · 不构成投资建议' : '行情仅供参考 · 不构成投资建议';
  return `[${label}]\n来源：${snapshot.source} | 行情时间：${shanghaiClock.format(new Date(snapshot.quoteAt))} (Asia/Shanghai)`;
}

export function renderMarket(snapshot: Snapshot): string {
  const { up, down, flat } = breadth(snapshot);
  const label = snapshot.mode === 'fixture' ? '演示自选池' : '自选池';
  return [
    `${label} ${snapshot.quotes.length} 只 | 上涨 ${up} | 下跌 ${down} | 持平 ${flat}`,
    ...snapshot.quotes.map(formatQuote),
  ].join('\n');
}

export { formatQuote as renderQuote };
