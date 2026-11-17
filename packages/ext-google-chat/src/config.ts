import { readApiConfig, readOptionalUrl } from '@plastic-barrel/channel-kit';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface GoogleChatConfig {
  /** The core's HTTP address without a trailing slash. */
  apiUrl: string;
  /**
   * API token with `channels.link`, `channels.credentials`, `notifications.view` and
   * `printers.view` (Google spec 7.1).
   */
  apiToken: string;
  /** The port the extension takes Google's events on; 8090 by default. */
  port: number;
  /** The root of the Chat REST API; a fake one stands in for it locally. */
  chatApiRoot: string;
  /**
   * Where Google's signing certificates are, for a fake that signs events locally; null for
   * Google's own.
   */
  certsUrl: string | null;
  /**
   * A token to send a fake Chat API instead of one from the core, for local runs; null otherwise.
   * Only with `chatApiRoot` set, so it never reaches Google.
   */
  fakeToken: string | null;
}

const DEFAULT_PORT = 8090;
const CHAT_API_ROOT = 'https://chat.googleapis.com';
/** Where Google Chat sends a Chat app's events on the farm's own host (Google spec 13). */
export const EVENTS_PATH = '/ext/google-chat/events';

/**
 * Reads the extension's settings from the environment. All problems are reported together, and
 * no secret is ever part of one, since they end up in logs.
 */
export function loadConfig(env: NodeJS.ProcessEnv): GoogleChatConfig {
  const problems: string[] = [];
  const { apiUrl, apiToken } = readApiConfig(
    env,
    problems,
    'channels.link, channels.credentials, notifications.view and printers.view',
  );

  const rawPort = env.PB_GOOGLE_CHAT_PORT ?? '';
  const port = rawPort === '' ? DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    problems.push(`PB_GOOGLE_CHAT_PORT must be a port number, got ${rawPort}`);
  }
  const chatApiRoot = readOptionalUrl(env, 'GOOGLE_CHAT_API_ROOT', problems) ?? CHAT_API_ROOT;
  const certsUrl = readOptionalUrl(env, 'GOOGLE_CHAT_CERTS_URL', problems);
  const fakeToken =
    (env.GOOGLE_CHAT_FAKE_TOKEN ?? '') === '' ? null : (env.GOOGLE_CHAT_FAKE_TOKEN ?? null);
  if (fakeToken !== null && (env.GOOGLE_CHAT_API_ROOT ?? '') === '') {
    problems.push(
      'GOOGLE_CHAT_FAKE_TOKEN works only with GOOGLE_CHAT_API_ROOT, for a fake Chat API',
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Invalid configuration:\n- ${problems.join('\n- ')}\n` +
        'See "Running the Google Chat bot locally" in CONTRIBUTING.md.',
    );
  }
  return { apiUrl, apiToken, port, chatApiRoot, certsUrl, fakeToken };
}

/**
 * The farm's public address (Farm settings), read from the core and cached for `ttlMs`, and the
 * events address made from it: the audience Google signs the events' ID tokens for. Both are null
 * while the farm has no public address. `ms` tells time for the cache (`performance.now`).
 */
export class EventAddress {
  readonly #client: Client;
  readonly #ttlMs: number;
  readonly #ms: () => number;
  #publicUrl: string | null = null;
  #fetchedAt = Number.NEGATIVE_INFINITY;

  constructor(client: Client, ttlMs: number, ms: () => number = () => performance.now()) {
    this.#client = client;
    this.#ttlMs = ttlMs;
    this.#ms = ms;
  }

  async publicUrl(): Promise<string | null> {
    if (this.#ms() - this.#fetchedAt > this.#ttlMs) {
      const { data } = await this.#client.GET('/api/settings');
      if (data === undefined) throw new Error('Could not load settings');
      const value = data.farm.publicUrl.replace(/\/+$/, '');
      this.#publicUrl = value === '' ? null : value;
      this.#fetchedAt = this.#ms();
    }
    return this.#publicUrl;
  }

  async eventsUrl(): Promise<string | null> {
    const base = await this.publicUrl();
    return base === null ? null : `${base}${EVENTS_PATH}`;
  }
}
