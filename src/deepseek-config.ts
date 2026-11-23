import { UserError } from './market.js';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic';
const supportedModels = ['deepseek-flash', 'deepseek-v4-pro'];

export function readDeepSeekConfig(env: NodeJS.ProcessEnv) {
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) {
    throw new UserError('请先配置 DEEPSEEK_API_KEY；离线 dashboard 和 quote 不需要 Key。');
  }
  const model = env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash';
  if (!supportedModels.includes(model)) {
    throw new UserError('DEEPSEEK_MODEL 只支持 deepseek-flash 或 deepseek-v4-pro。');
  }
  return { apiKey, model };
}

export function deepSeekChildEnv(config: ReturnType<typeof readDeepSeekConfig>, workDir: string, hostEnv: NodeJS.ProcessEnv) {
  // Do not inherit ANTHROPIC_* / proxy / other service credentials from the host.
  return {
    PATH: hostEnv.PATH,
    // Windows needs its system paths to start the bundled executable.
    SystemRoot: hostEnv.SystemRoot,
    WINDIR: hostEnv.WINDIR,
    HOME: workDir,
    USERPROFILE: workDir,
    CLAUDE_CONFIG_DIR: workDir,
    ANTHROPIC_BASE_URL: DEEPSEEK_BASE_URL,
    ANTHROPIC_AUTH_TOKEN: config.apiKey,
    ANTHROPIC_MODEL: config.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: config.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: config.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: config.model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    ENABLE_TOOL_SEARCH: 'false',
  };
}
