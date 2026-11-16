import { randomBytes } from 'node:crypto';
import type { Clock } from '@plastic-barrel/core';
import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  type Configuration,
  calculatePKCECodeChallenge,
  discovery,
  enableNonRepudiationChecks,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
} from 'openid-client';

/** Google's issuer identifier; its discovery document names every endpoint (Google spec 5.2). */
export const GOOGLE_ISSUER = new URL('https://accounts.google.com');

/** The OpenID Connect issuer sign-in talks to: Google, or a fake one in tests. */
export interface OidcIssuer {
  url: URL;
  /**
   * Applied to every client configuration made for this issuer. Only a test sets it, to let its
   * fake issuer answer over plain HTTP on the loopback.
   */
  configure?: (config: Configuration) => void;
}

/** The farm's OAuth client, from its settings and secrets. */
export interface OidcClient {
  clientId: string;
  clientSecret: string;
  /** `{publicUrl}/api/auth/google/callback`, registered with the client. */
  redirectUrl: string;
}

/** Signing in, or linking the account to the person who is signed in (Google spec 5.4). */
export type SignInPurpose = 'sign-in' | 'link';

/** The account the issuer vouched for, from the checked ID token. */
export interface VouchedAccount {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  /** The Workspace domain; null for a personal account. */
  hd: string | null;
}

export type SignInOutcome =
  | { ok: true; purpose: SignInPurpose; userId: string | null; account: VouchedAccount }
  /** `purpose` is null when the flow was not found, so nobody knows what it was for. */
  | { ok: false; purpose: SignInPurpose | null; reason: string };

/** What the server keeps of a flow between start and callback; never sent to the browser. */
interface Pending {
  state: string;
  nonce: string;
  verifier: string;
  purpose: SignInPurpose;
  userId: string | null;
  expiresAt: number;
}

/** How long a person has at Google before the flow is forgotten. */
export const FLOW_TTL_MS = 10 * 60 * 1000;
/** Flows kept at most; the oldest go first, so a flood of starts cannot fill the memory. */
const MAX_PENDING = 10_000;

/**
 * Sign-in with Google as OpenID Connect's authorization code flow with PKCE, `state` and `nonce`
 * (Google spec 5.2). The three values stay in this process, keyed by a random id that the browser
 * carries in a cookie; the core runs as a single instance (ADR 0007), and a restart only makes a
 * person start again. The issuer's discovery document is read once per client and kept. No token of
 * the issuer is kept: the ID token is read once and dropped.
 */
export class GoogleSignIn {
  readonly #issuer: OidcIssuer;
  readonly #clock: Clock;
  readonly #pending = new Map<string, Pending>();
  #config: { key: string; config: Promise<Configuration> } | null = null;

  constructor(options: { issuer: OidcIssuer; clock: Clock }) {
    this.#issuer = options.issuer;
    this.#clock = options.clock;
  }

  /** Starts a flow: the id for the cookie and the address at the issuer to send the browser to. */
  async start(
    client: OidcClient,
    purpose: SignInPurpose,
    userId: string | null,
  ): Promise<{ id: string; location: URL }> {
    const config = await this.#configuration(client);
    const verifier = randomPKCECodeVerifier();
    const pending: Pending = {
      state: randomState(),
      nonce: randomNonce(),
      verifier,
      purpose,
      userId,
      expiresAt: this.#now() + FLOW_TTL_MS,
    };
    const location = buildAuthorizationUrl(config, {
      redirect_uri: client.redirectUrl,
      scope: 'openid email profile',
      code_challenge: await calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state: pending.state,
      nonce: pending.nonce,
    });
    const id = randomBytes(32).toString('base64url');
    this.#sweep();
    this.#pending.set(id, pending);
    return { id, location };
  }

  /**
   * Finishes the flow the cookie names: checks the state, exchanges the code with the PKCE verifier,
   * checks the ID token and its nonce and reads the account from it. A flow finishes once, whatever
   * the result. `query` is the callback's query string, as the issuer sent it.
   */
  async finish(id: string | undefined, client: OidcClient, query: string): Promise<SignInOutcome> {
    const pending = id === undefined ? undefined : this.#pending.get(id);
    if (id !== undefined) this.#pending.delete(id);
    if (pending === undefined) return { ok: false, purpose: null, reason: 'no_flow' };
    const failed = (reason: string): SignInOutcome => ({
      ok: false,
      purpose: pending.purpose,
      reason,
    });
    if (pending.expiresAt <= this.#now()) return failed('expired');
    const current = new URL(client.redirectUrl);
    current.search = query;
    try {
      const config = await this.#configuration(client);
      const tokens = await authorizationCodeGrant(config, current, {
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        pkceCodeVerifier: pending.verifier,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (claims === undefined || typeof claims.sub !== 'string') return failed('no_id_token');
      return {
        ok: true,
        purpose: pending.purpose,
        userId: pending.userId,
        account: {
          sub: claims.sub,
          email: typeof claims.email === 'string' ? claims.email : null,
          emailVerified: claims.email_verified === true,
          hd: typeof claims.hd === 'string' ? claims.hd : null,
        },
      };
    } catch (error) {
      // The message names what did not match; the code, the tokens and the secret are not in it.
      return failed(error instanceof Error ? error.message : 'unknown');
    }
  }

  /** The client's configuration, discovered once for the same client ID and secret. */
  async #configuration(client: OidcClient): Promise<Configuration> {
    const key = `${client.clientId}\n${client.clientSecret}`;
    if (this.#config?.key !== key) {
      const configure = this.#issuer.configure;
      const config = discovery(this.#issuer.url, client.clientId, client.clientSecret, undefined, {
        execute: [...(configure === undefined ? [] : [configure]), enableNonRepudiationChecks],
      });
      this.#config = { key, config };
      // A failed discovery is tried again on the next sign-in.
      config.catch(() => {
        if (this.#config?.config === config) this.#config = null;
      });
    }
    return this.#config.config;
  }

  /** Drops flows that ran out, and the oldest ones beyond the limit. */
  #sweep(): void {
    const now = this.#now();
    for (const [id, pending] of this.#pending) {
      if (pending.expiresAt <= now) this.#pending.delete(id);
    }
    for (const id of this.#pending.keys()) {
      if (this.#pending.size < MAX_PENDING) break;
      this.#pending.delete(id);
    }
  }

  #now(): number {
    return this.#clock.now().getTime();
  }
}

/**
 * A username from an email address (Google spec 5.5): the part before `@`, lower case, with anything
 * but letters, digits, dots, underscores and hyphens turned into hyphens; `user` when nothing is left.
 * The repository makes it unique.
 */
export function usernameFromEmail(email: string): string {
  const local = email.slice(0, Math.max(0, email.lastIndexOf('@'))) || email;
  const name = local
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return name === '' ? 'user' : name;
}
