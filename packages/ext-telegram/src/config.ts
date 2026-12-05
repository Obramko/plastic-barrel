import { readApiConfig } from '@plastic-barrel/channel-kit';

export interface TelegramConfig {
  botToken: string;
  /** Bot API root for a self-hosted Bot API server; null for Telegram's own. */
  apiRoot: string | null;
  /** The core's HTTP address without a trailing slash. */
  apiUrl: string;
  /** API token with `channels.link`, `notifications.view` and `printers.view`. */
  apiToken: string;
}

/**
 * Reads the extension's settings from the environment. All problems are reported together. The bot
 * token is never part of an error message, since those end up in logs.
 */
export function loadConfig(env: NodeJS.ProcessEnv): TelegramConfig {
  const problems: string[] = [];

  const botToken = env.TELEGRAM_BOT_TOKEN ?? '';
  if (botToken === '')
    problems.push('TELEGRAM_BOT_TOKEN is not set: the token @BotFather gave you');
  else if (!/^\d+:[\w-]+$/.test(botToken))
    problems.push('TELEGRAM_BOT_TOKEN does not look like a bot token (digits:letters)');

  const apiRoot = (env.TELEGRAM_API_ROOT ?? '').replace(/\/+$/, '');
  if (apiRoot !== '' && !/^https?:\/\//.test(apiRoot))
    problems.push(`TELEGRAM_API_ROOT must start with http:// or https://, got ${apiRoot}`);

  const { apiUrl, apiToken } = readApiConfig(
    env,
    problems,
    'channels.link, notifications.view and printers.view',
  );

  if (problems.length > 0) {
    throw new Error(
      `Invalid configuration:\n- ${problems.join('\n- ')}\n` +
        'See "Set up the Telegram bot" at /docs/getting-started/telegram-bot on the farm, or ' +
        '"Running the Telegram bot locally" in CONTRIBUTING.md for development.',
    );
  }
  return {
    botToken,
    apiRoot: apiRoot === '' ? null : apiRoot,
    apiUrl,
    apiToken,
  };
}

/** Variables earlier versions read that a setting has replaced (ADR 0011), with that setting. */
const REPLACED: Record<string, string> = {
  PB_TELEGRAM_GROUP_S: 'the grouping window (notificationGroupS)',
};

/** Variables earlier versions read that the server now reads, with where the bot takes them from. */
const MOVED: Record<string, string> = {
  PB_WEB_URL: 'set it for the server; the bot takes the farm’s public address from the server',
};

/**
 * One warning for each replaced or moved variable that is still set, so an upgraded deployment
 * learns why its value no longer applies. The extension logs them once at startup.
 */
export function replacedVariableWarnings(env: NodeJS.ProcessEnv): string[] {
  const replaced = Object.entries(REPLACED)
    .filter(([name]) => env[name] !== undefined)
    .map(([name, setting]) => `${name} is no longer read: set ${setting} in Farm settings instead`);
  const moved = Object.entries(MOVED)
    .filter(([name]) => (env[name] ?? '') !== '')
    .map(([name, now]) => `${name} is no longer read by the bot: ${now}`);
  return [...replaced, ...moved];
}
