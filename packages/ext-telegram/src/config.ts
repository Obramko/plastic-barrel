export interface TelegramConfig {
  botToken: string;
  /** Bot API root for a self-hosted Bot API server; null for Telegram's own. */
  apiRoot: string | null;
  /** The core's HTTP address without a trailing slash. */
  apiUrl: string;
  /** API token with `channels.link`, `notifications.view` and `printers.view`. */
  apiToken: string;
  /** Seconds notifications for one chat are collected before they are sent as one message. */
  groupS: number;
}

const MAX_GROUP_S = 600;

/**
 * Reads the extension's settings from the environment. All problems are reported together. The bot
 * token is never part of an error message, since those end up in logs.
 */
export function loadConfig(env: NodeJS.ProcessEnv): TelegramConfig {
  const problems: string[] = [];

  const botToken = env.TELEGRAM_BOT_TOKEN ?? '';
  if (botToken === '') problems.push('TELEGRAM_BOT_TOKEN is not set');
  else if (!/^\d+:[\w-]+$/.test(botToken))
    problems.push('TELEGRAM_BOT_TOKEN does not look like a bot token (digits:letters)');

  const apiRoot = (env.TELEGRAM_API_ROOT ?? '').replace(/\/+$/, '');
  if (apiRoot !== '' && !/^https?:\/\//.test(apiRoot))
    problems.push(`TELEGRAM_API_ROOT must start with http:// or https://, got ${apiRoot}`);

  const apiUrl = (env.PB_API_URL ?? '').replace(/\/+$/, '');
  if (apiUrl === '') problems.push('PB_API_URL is not set');
  else if (!/^https?:\/\//.test(apiUrl))
    problems.push(`PB_API_URL must start with http:// or https://, got ${apiUrl}`);

  const apiToken = env.PB_API_TOKEN ?? '';
  if (apiToken === '') problems.push('PB_API_TOKEN is not set');
  else if (!apiToken.startsWith('pb_')) problems.push('PB_API_TOKEN must be a pb_… API token');

  const groupS = Number(env.PB_TELEGRAM_GROUP_S ?? 30);
  if (!Number.isInteger(groupS) || groupS < 0 || groupS > MAX_GROUP_S) {
    problems.push(
      `PB_TELEGRAM_GROUP_S must be a whole number of seconds 0-${MAX_GROUP_S}, got ${env.PB_TELEGRAM_GROUP_S}`,
    );
  }

  if (problems.length > 0) {
    throw new Error(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  }
  return { botToken, apiRoot: apiRoot === '' ? null : apiRoot, apiUrl, apiToken, groupS };
}
