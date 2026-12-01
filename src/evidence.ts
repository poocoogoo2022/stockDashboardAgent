import { breadth, changePercent, lookupQuote, renderHeader, renderMarket, renderQuote, UserError } from './market.js';
import type { Quote, Snapshot } from './market.js';

export const MAX_TOOL_CALLS = 6;

export function collectEvidence(snapshot: Snapshot) {
  const metadata = {
    source: snapshot.source,
    quoteAt: snapshot.quoteAt,
    mode: snapshot.mode,
    timestampKind: snapshot.timestampKind,
    session: snapshot.session,
    tradingDay: snapshot.tradingDay,
  };
  const quotes = new Map<string, Quote>();
  let overview = false;
  let attempts = 0;
  let failures = 0;

  function attempt<T>(action: () => T): T {
    attempts++;
    try {
      if (attempts > MAX_TOOL_CALLS) throw new UserError('已达到本次查询的工具调用上限。');
      return action();
    } catch (err) {
      failures++;
      throw err;
    }
  }

  return {
    getOverview() {
      return attempt(() => {
        overview = true;
        return { ...metadata, scope: 'watchlist', count: snapshot.quotes.length, ...breadth(snapshot) };
      });
    },
    getQuote(symbol: string) {
      return attempt(() => {
        const quote = lookupQuote(snapshot, symbol);
        quotes.set(quote.symbol, quote);
        return { ...metadata, ...quote, changePercent: changePercent(quote) };
      });
    },
    render(): string {
      if (!overview && quotes.size === 0) {
        throw new UserError('未取得可核对的工具结果。请用 dashboard、quote，或重试一个具体的行情问题。');
      }
      const body = overview ? renderMarket(snapshot) : [...quotes.values()].map(renderQuote).join('\n');
      const pool = snapshot.mode === 'live' ? '自选池' : '演示池';
      const warning = failures ? `\n部分工具查询未取得结果（例如标的不在${pool}、本次取数失败或超出调用上限）。` : '';
      return `${renderHeader(snapshot)}\n${body}${warning}`;
    },
  };
}
