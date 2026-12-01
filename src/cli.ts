import { AkshareProvider } from './akshare.js';
import { fixtureProvider } from './fixture.js';
import { lookupQuote, renderHeader, renderMarket, renderQuote, UserError, validateSnapshot } from './market.js';
import type { QuoteProvider, Snapshot } from './market.js';
import { parseWatchlist } from './watchlist.js';

const help = `用法：npm start -- <命令> [--live]
  dashboard [--live]        查看自选池概览
  quote <代码> [--live]      查看单只标的（例：600000.SH）
  ask [--live] "<问题>"      让 DeepSeek 选择只读工具（实验性）
  --help                    显示帮助

默认使用合成演示行情（离线、无需 Key）。--live 使用 AKShare 的东方财富
快照，需要设置 WATCHLIST=600000.SH,000001.SZ 并安装 Python 依赖 akshare。`;

interface CliOptions {
  out?: (line: string) => void;
  error?: (line: string) => void;
  ask?: (question: string, snapshot: Snapshot) => Promise<string>;
  /** Injectable for tests; defaults to fixture or AKShare based on --live. */
  provider?: (live: boolean) => QuoteProvider;
}

async function askDeepSeek(question: string, snapshot: Snapshot): Promise<string> {
  const { runDeepSeek } = await import('./deepseek.js');
  return runDeepSeek(question, snapshot);
}

export async function runCli(args: readonly string[], options: CliOptions = {}): Promise<number> {
  const { out = console.log, error = console.error, ask = askDeepSeek } = options;
  const unknownFlag = args.find((arg) => arg.startsWith('-') && !['--live', '--help', '-h'].includes(arg));
  const live = args.includes('--live');
  const positional = args.filter((arg) => !arg.startsWith('-'));
  const [command, input] = positional;
  if (unknownFlag) {
    error(`未知参数 ${unknownFlag}。请运行 npm start -- --help。`);
    return 1;
  }
  if (positional.length === 0 && args.every((arg) => ['--help', '-h', '--live'].includes(arg))) {
    out(help);
    return 0;
  }
  try {
    if (!(command === 'dashboard' && positional.length === 1) &&
        !((command === 'quote' || command === 'ask') && positional.length === 2 && input?.trim())) {
      throw new UserError('命令或参数不正确。请运行 npm start -- --help。');
    }
    const question = command === 'ask' ? input?.trim() ?? '' : '';
    if (question.length > 500) throw new UserError('问题不能超过 500 个字符。');
    const provider = options.provider?.(live) ??
      (live ? new AkshareProvider({ symbols: parseWatchlist(process.env.WATCHLIST) }) : fixtureProvider);
    const snapshot = validateSnapshot(await provider.getSnapshot());
    if (command === 'ask') {
      out(await ask(question, snapshot));
    } else {
      const body = command === 'dashboard' ? renderMarket(snapshot) : renderQuote(lookupQuote(snapshot, input ?? ''));
      out(`${renderHeader(snapshot)}\n${body}`);
    }
    return 0;
  } catch (err) {
    error(err instanceof UserError ? err.message : '运行失败。请检查安装和配置后重试。');
    return 1;
  }
}
