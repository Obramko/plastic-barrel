import { createHash } from 'node:crypto';
import type { Clock } from '@plastic-barrel/core';
import type { FarmSecretRepository } from '@plastic-barrel/db';
import { JWT } from 'google-auth-library';

/** The scope of a Chat app speaking as itself (Google spec 6.4). */
export const CHAT_BOT_SCOPE = 'https://www.googleapis.com/auth/chat.bot';

/** A token is handed out again until this long before it expires; then a new one is minted. */
const RENEW_BEFORE_MS = 5 * 60_000;

/** What the farm needs of a service account key file to sign with it. */
export interface ServiceAccountKey {
  clientEmail: string;
  privateKey: string;
}

/** A short-lived access token and when it expires. */
export interface AccessToken {
  accessToken: string;
  expiresAt: Date;
}

/** Exchanges a service account key for an access token; the real one asks Google. */
export type AccessTokenMinter = (key: ServiceAccountKey) => Promise<AccessToken>;

/**
 * The key in a service account key file (JSON), or why the text is not one. The reason never quotes
 * the file, which holds a private key.
 */
export function parseServiceAccountKey(text: string): ServiceAccountKey | { refused: string } {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { refused: 'The file is not JSON' };
  }
  if (typeof file !== 'object' || file === null) return { refused: 'The file is not a key file' };
  const {
    type,
    client_email: clientEmail,
    private_key: privateKey,
  } = file as Record<string, unknown>;
  if (type !== 'service_account') return { refused: 'The file is not a service account key' };
  if (typeof clientEmail !== 'string' || !clientEmail.includes('@')) {
    return { refused: 'The key file has no client_email' };
  }
  if (typeof privateKey !== 'string' || !privateKey.includes('PRIVATE KEY')) {
    return { refused: 'The key file has no private_key' };
  }
  return { clientEmail, privateKey };
}

/**
 * Signs a JWT with the key and exchanges it at Google for an access token with the Chat app's scope,
 * through `google-auth-library`. `fetch` replaces the network in tests; no test reaches Google.
 */
export function googleTokenMinter(options: { fetch?: typeof fetch } = {}): AccessTokenMinter {
  return async (key) => {
    const client = new JWT({
      email: key.clientEmail,
      key: key.privateKey,
      scopes: [CHAT_BOT_SCOPE],
      ...(options.fetch === undefined
        ? {}
        : { transporterOptions: { fetchImplementation: options.fetch } }),
    });
    const credentials = await client.authorize();
    if (
      typeof credentials.access_token !== 'string' ||
      typeof credentials.expiry_date !== 'number'
    ) {
      throw new Error('Google answered without an access token');
    }
    return {
      accessToken: credentials.access_token,
      expiresAt: new Date(credentials.expiry_date),
    };
  };
}

/** Why no token came: no key is stored, or the service refused or could not be reached. */
export class CredentialsUnavailable extends Error {
  readonly reason: 'not_configured' | 'refused';

  constructor(reason: 'not_configured' | 'refused') {
    super(reason === 'not_configured' ? 'No service account key is set' : 'No token was minted');
    this.name = 'CredentialsUnavailable';
    this.reason = reason;
  }
}

/**
 * Short-lived Google Chat tokens from the farm's service account key (Google spec 6.4). A token is
 * reused until five minutes before it expires; a replaced key gets a new one at once. The key stays
 * here; the token is what leaves.
 */
export class GoogleChatCredentials {
  readonly #secrets: Pick<FarmSecretRepository, 'get'>;
  readonly #mint: AccessTokenMinter;
  readonly #clock: Clock;
  #cached: { keyHash: string; token: AccessToken } | null = null;

  constructor(deps: {
    secrets: Pick<FarmSecretRepository, 'get'>;
    mint: AccessTokenMinter;
    clock: Clock;
  }) {
    this.#secrets = deps.secrets;
    this.#mint = deps.mint;
    this.#clock = deps.clock;
  }

  async token(): Promise<AccessToken> {
    const text = await this.#secrets.get('google_service_account_key');
    const key = text === null ? null : parseServiceAccountKey(text);
    if (key === null || 'refused' in key) throw new CredentialsUnavailable('not_configured');
    const keyHash = createHash('sha256')
      .update(text ?? '')
      .digest('hex');
    const now = this.#clock.now().getTime();
    const cached = this.#cached;
    if (
      cached !== null &&
      cached.keyHash === keyHash &&
      cached.token.expiresAt.getTime() - RENEW_BEFORE_MS > now
    ) {
      return cached.token;
    }
    let token: AccessToken;
    try {
      token = await this.#mint(key);
    } catch {
      // The error may carry the signed request; only that it failed leaves here.
      throw new CredentialsUnavailable('refused');
    }
    this.#cached = { keyHash, token };
    return token;
  }
}
