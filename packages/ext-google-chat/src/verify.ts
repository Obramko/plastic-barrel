import { OAuth2Client } from 'google-auth-library';

/** The account Google Chat signs the events to a Chat app as (Google spec 1.3). */
export const CHAT_EMAIL = 'chat@system.gserviceaccount.com';
/** The issuers of Google's ID tokens. */
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export type Verdict = { ok: true } | { ok: false; reason: string };

/**
 * Why `google-auth-library` refused a token, in words that never quote it. The library's own
 * messages may carry the whole token, so they are matched here and never passed on.
 */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('Failed to retrieve verification certificates')) {
    return "could not fetch Google's signing certificates";
  }
  if (/Wrong recipient/.test(message)) return 'the token is for another address';
  if (/Invalid issuer/.test(message)) return 'the token is not from Google';
  if (/Token used too late|Token used too early|Expiration time too far/.test(message)) {
    return 'the token is expired or not valid yet';
  }
  if (/Invalid token signature|No pem found/.test(message)) {
    return 'the token is not signed by Google';
  }
  return 'the token is not a valid ID token';
}

/**
 * Checks that a request to the events endpoint comes from Google Chat (Google spec 7.3): its bearer
 * token is an ID token Google signed, for the events address as audience, whose email is
 * `chat@system.gserviceaccount.com` and verified. `certsUrl` replaces Google's certificates, for a
 * local fake. A verdict that refuses says why without the token, so it may be logged.
 */
export class EventVerifier {
  readonly #client: OAuth2Client;

  constructor(options: { certsUrl?: string | null } = {}) {
    this.#client = new OAuth2Client({
      issuers: ISSUERS,
      ...(options.certsUrl == null
        ? {}
        : { endpoints: { oauth2FederatedSignonPemCertsUrl: options.certsUrl } }),
    });
  }

  /** `authorization` is the request's header; `audience` the events address, null while unknown. */
  async verify(authorization: string | undefined, audience: string | null): Promise<Verdict> {
    if (audience === null) return { ok: false, reason: "the farm's public address is not set" };
    const match = /^Bearer\s+(\S+)$/.exec(authorization ?? '');
    const idToken = match?.[1];
    if (idToken === undefined) return { ok: false, reason: 'no bearer token' };
    let payload: { email?: string; email_verified?: boolean } | undefined;
    try {
      const ticket = await this.#client.verifyIdToken({ idToken, audience });
      payload = ticket.getPayload();
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
    if (payload?.email !== CHAT_EMAIL) return { ok: false, reason: 'the token is not Chat’s' };
    if (payload.email_verified !== true) {
      return { ok: false, reason: 'the token’s email is not verified' };
    }
    return { ok: true };
  }
}
