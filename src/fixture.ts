import type { QuoteProvider, Snapshot } from './market.js';

// Only the code format is realistic. Names and prices are synthetic.
export const fixtureSnapshot = {
  mode: 'fixture',
  source: 'fixture',
  quoteAt: '2026-01-05T02:30:00Z',
  timestampKind: 'source',
  quotes: [
    { symbol: '600000.SH', name: '沪市样例 A', lastFen: 1028, previousCloseFen: 1000 },
    { symbol: '000001.SZ', name: '深市样例 B', lastFen: 1089, previousCloseFen: 1100 },
    { symbol: '600519.SH', name: '沪市样例 C', lastFen: 150000, previousCloseFen: 150000 },
  ],
} as const satisfies Snapshot;

export const fixtureProvider: QuoteProvider = {
  async getSnapshot() {
    return fixtureSnapshot;
  },
};
