import { readApiConfig, readOptionalUrl } from '@plastic-barrel/channel-kit';

export interface TelegramConfig {
  botToken: string;
  /** Bot API root for a self-hosted Bot API server; null for Telegram's own. */
  apiRoot: string | null;
  /** The core's HTTP address without a trailing slash. */
  apiUrl: string;
  /** API token with `channels.link`, `notifications.view` and `printers.view`. */
  apiToken: string;
  /**
   * The address people open the app at, without a trailing slash; null when not set. Messages that
   * send people to a page of the app, such as a repeat that did not start, link there.
   */
  webUrl: string | null;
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
  const webUrl = readOptionalUrl(env, 'PB_WEB_URL', problems);

  if (problems.length > 0) {
    throw new Error(
      `Invalid configuration:\n- ${problems.join('\n- ')}\n` +
        'See "Running the Telegram bot locally" in CONTRIBUTING.md.',
    );
  }
  return {
    botToken,
    apiRoot: apiRoot === '' ? null : apiRoot,
    apiUrl,
    apiToken,
    webUrl,
  };
}

/** Variables earlier versions read that a setting has replaced (ADR 0011), with that setting. */
const REPLACED: Record<string, string> = {
  PB_TELEGRAM_GROUP_S: 'the grouping window (notificationGroupS)',
};

/**
 * One warning for each replaced variable that is still set, so an upgraded deployment learns why
 * its value no longer applies. The extension logs them once at startup.
 */
export function replacedVariableWarnings(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(REPLACED)
    .filter(([name]) => env[name] !== undefined)
    .map(([name, setting]) => `${name} is no longer read: set ${setting} in Farm settings instead`);
}
