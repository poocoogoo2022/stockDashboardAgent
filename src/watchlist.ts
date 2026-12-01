import { UserError } from './market.js';

export const MAX_WATCHLIST = 30;
const symbolPattern = /^\d{6}\.(SH|SZ)$/;

/** Requires an explicit exchange suffix; guessing the market from the code is out of scope. */
export function parseWatchlist(value: string | undefined): string[] {
  const items = (value ?? '').split(/[\s,，]+/).map((item) => item.trim().toUpperCase()).filter(Boolean);
  if (items.length === 0) {
    throw new UserError('实盘模式需要 WATCHLIST，例如 WATCHLIST=600000.SH,000001.SZ（最多 30 只）。');
  }
  if (items.length > MAX_WATCHLIST) {
    throw new UserError(`WATCHLIST 最多 ${MAX_WATCHLIST} 只，请精简后重试。`);
  }
  const seen = new Set<string>();
  for (const symbol of items) {
    if (!symbolPattern.test(symbol)) {
      throw new UserError(`WATCHLIST 中的 "${symbol}" 无效；请使用 600000.SH 这样的六位代码加 .SH / .SZ 后缀。`);
    }
    if (seen.has(symbol)) throw new UserError(`WATCHLIST 中重复出现 ${symbol}。`);
    seen.add(symbol);
  }
  return items;
}
