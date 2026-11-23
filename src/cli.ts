import { fixtureProvider } from './fixture.js';
import { lookupQuote, renderHeader, renderMarket, renderQuote, UserError, validateSnapshot } from './market.js';
import type { Snapshot } from './market.js';

const help = `用法：npm start -- <命令>
  dashboard       查看演示自选池概览
  quote <代码>     查看单只演示标的（例：600000.SH）
  ask "<问题>"     让 DeepSeek 选择只读工具（实验性；仍是合成行情）
  --help          显示帮助`;

interface CliOptions {
  out?: (line: string) => void;
  error?: (line: string) => void;
  ask?: (question: string, snapshot: Snapshot) => Promise<string>;
}

async function askDeepSeek(question: string, snapshot: Snapshot): Promise<string> {
  const { runDeepSeek } = await import('./deepseek.js');
  return runDeepSeek(question, snapshot);
}

export async function runCli(args: readonly string[], options: CliOptions = {}): Promise<number> {
  const { out = console.log, error = console.error, ask = askDeepSeek } = options;
  const [command, input] = args;
  if (args.length === 0 || (args.length === 1 && ['--help', '-h'].includes(command ?? ''))) {
    out(help);
    return 0;
  }
  try {
    if (!(command === 'dashboard' && args.length === 1) &&
        !((command === 'quote' || command === 'ask') && args.length === 2 && input?.trim())) {
      throw new UserError('命令或参数不正确。请运行 npm start -- --help。');
    }
    const snapshot = validateSnapshot(await fixtureProvider.getSnapshot());
    if (command === 'ask' && input) {
      const question = input.trim();
      if (question.length > 500) throw new UserError('问题不能超过 500 个字符。');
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
