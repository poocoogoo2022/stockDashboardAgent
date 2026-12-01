import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UserError, validateSnapshot } from './market.js';
import type { ExcludedSymbol, Quote, QuoteProvider, Snapshot } from './market.js';

const DEFAULT_HELPER = fileURLToPath(new URL('../scripts/akshare_quotes.py', import.meta.url));
const SOURCE = 'akshare / 东方财富盘口快照';

export interface HelperResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly timedOut: boolean;
}

export type HelperRunner = (args: readonly string[], timeoutMs: number) => Promise<HelperResult>;

export function spawnHelper(pythonPath: string): HelperRunner {
  return (args, timeoutMs) => new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // AKShare's progress bars write to stderr; keep real errors readable.
      env: { ...process.env, TQDM_DISABLE: '1' },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, timedOut });
    });
  });
}

export interface AkshareProviderOptions {
  readonly symbols: readonly string[];
  readonly pythonPath?: string;
  readonly helperPath?: string;
  readonly timeoutMs?: number;
  /** Injectable for tests; defaults to spawning the Python helper. */
  readonly runHelper?: HelperRunner;
  readonly now?: () => Date;
}

interface HelperQuote {
  readonly symbol: unknown;
  readonly name: unknown;
  readonly lastPrice: unknown;
  readonly previousClose: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFen(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const fen = Math.round(value * 100);
  return Number.isSafeInteger(fen) && fen > 0 ? fen : null;
}

function failureReason(message: string): string {
  return /限流|RateLimit/i.test(message) ? '接口限流，稍后再试' : '取数失败';
}

const clockFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
});

export function inTradingSession(at: Date): boolean {
  const parts = Object.fromEntries(clockFormat.formatToParts(at).map((part) => [part.type, part.value]));
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60);
}

export class AkshareProvider implements QuoteProvider {
  readonly #symbols: readonly string[];
  readonly #pythonPath: string;
  readonly #helperPath: string;
  readonly #timeoutMs: number;
  readonly #run: HelperRunner;
  readonly #now: () => Date;

  constructor(options: AkshareProviderOptions) {
    if (options.symbols.length === 0) throw new UserError('实盘模式至少需要一只自选股。');
    this.#symbols = options.symbols;
    this.#pythonPath = options.pythonPath ?? process.env.AKSHARE_PYTHON ?? 'python3';
    this.#helperPath = options.helperPath ?? DEFAULT_HELPER;
    this.#timeoutMs = options.timeoutMs ?? 45_000;
    this.#run = options.runHelper ?? spawnHelper(this.#pythonPath);
    this.#now = options.now ?? (() => new Date());
  }

  async getSnapshot(): Promise<Snapshot> {
    let result: HelperResult;
    try {
      result = await this.#run(
        [this.#helperPath, '--symbols', this.#symbols.join(',')],
        this.#timeoutMs,
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        throw new UserError('找不到 Python 解释器；请安装 Python 并执行 pip install akshare，或用 AKSHARE_PYTHON 指定解释器。');
      }
      throw new UserError('无法启动 AKShare 取数脚本。');
    }
    if (result.timedOut) throw new UserError(`AKShare 取数超时（${Math.round(this.#timeoutMs / 1000)} 秒）。`);
    if (result.code !== 0) {
      if (/No module named ['"]?akshare/i.test(result.stderr)) {
        throw new UserError('该 Python 解释器未安装 akshare；请执行 pip install akshare，或用 AKSHARE_PYTHON 指定已安装的解释器。');
      }
      throw new UserError('AKShare 取数脚本执行失败；请检查 Python 环境后重试。');
    }

    let output: unknown;
    try {
      output = JSON.parse(result.stdout);
    } catch {
      throw new UserError('AKShare 取数脚本返回了无法解析的结果。');
    }
    if (!isRecord(output) || !Array.isArray(output.quotes) || !Array.isArray(output.failures)) {
      throw new UserError('AKShare 取数结果缺少行情或失败明细。');
    }
    const collectedAt = typeof output.collectedAt === 'string' ? output.collectedAt : '';
    const collectedMs = Date.parse(collectedAt);
    if (!/^\d{4}-\d{2}-\d{2}T.*[+-]\d{2}:\d{2}$/.test(collectedAt) || !Number.isFinite(collectedMs)) {
      throw new UserError('AKShare 取数结果缺少带时区的采集时间。');
    }
    if (collectedMs > this.#now().getTime() + 5 * 60_000) {
      throw new UserError('AKShare 取数脚本的时钟明显超前，已拒绝该结果。');
    }

    const requested = new Set(this.#symbols);
    const quotes: Quote[] = [];
    for (const row of output.quotes as HelperQuote[]) {
      if (!isRecord(row) || typeof row.symbol !== 'string' || !requested.has(row.symbol)) {
        throw new UserError('AKShare 返回了自选池以外的证券，已拒绝该结果。');
      }
      const lastFen = toFen(row.lastPrice);
      const previousCloseFen = toFen(row.previousClose);
      if (lastFen === null || previousCloseFen === null) continue;
      const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : row.symbol.slice(0, 6);
      quotes.push({ symbol: row.symbol, name, lastFen, previousCloseFen });
    }
    const failed = output.failures.filter((row): row is { symbol: string; message: string } =>
      isRecord(row) && typeof row.symbol === 'string' && requested.has(row.symbol));
    const excluded: ExcludedSymbol[] = failed.map((row) => ({
      symbol: row.symbol,
      reason: failureReason(typeof row.message === 'string' ? row.message : ''),
    }));
    const missing = [...requested].filter((symbol) =>
      !quotes.some((quote) => quote.symbol === symbol) && !excluded.some((row) => row.symbol === symbol));
    for (const symbol of missing) excluded.push({ symbol, reason: '数据源未返回该标的' });

    if (quotes.length === 0) {
      if (excluded.length && excluded.every((row) => row.reason.startsWith('接口限流'))) {
        throw new UserError('东方财富行情接口当前限流；请约 5 分钟后再试，期间不要连续重试，否则可能延长限流。');
      }
      throw new UserError(`未取得任何自选池行情：${excluded.map((row) => `${row.symbol}（${row.reason}）`).join('、')}`);
    }

    const at = new Date(collectedMs);
    const calendarChecked = output.calendarChecked === true;
    const tradingDay = output.tradingDay === true ? true : output.tradingDay === false ? false : null;
    const session = tradingDay === false ? 'closed' : inTradingSession(at) ? 'open' : 'closed';
    return validateSnapshot({
      mode: 'live',
      source: SOURCE,
      quoteAt: collectedAt,
      timestampKind: 'observed',
      session,
      tradingDay,
      calendarChecked,
      excluded,
      quotes,
    });
  }
}
