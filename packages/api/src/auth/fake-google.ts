import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The account a test signs in with at the fake issuer, as the ID token's claims. */
export interface FakeGoogleAccount {
  sub: string;
  email?: string;
  email_verified?: boolean;
  hd?: string;
}

interface IssuedCode {
  account: FakeGoogleAccount;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | undefined;
  /** Overrides of the ID token's claims, to make a bad token on purpose. */
  claims: Record<string, unknown>;
}

const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/**
 * A minimal OpenID Connect issuer for tests, in place of Google: a discovery document, a JWKS with a
 * key generated at start, and a token endpoint that checks the client secret, the redirect address
 * and PKCE and signs ID tokens with RS256. A test plays the browser at Google with `authorize`, which
 * hands out a code for the parameters the farm sent. No test reaches Google.
 */
export class FakeGoogle {
  readonly #server: Server;
  readonly #keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly #kid = randomBytes(8).toString('hex');
  readonly #codes = new Map<string, IssuedCode>();
  readonly #clientSecret: string;
  readonly #now: () => Date;
  #url = '';
  /** How many times the token endpoint was called. */
  tokenRequests = 0;

  /** `now` gives the time the ID tokens are issued at; the client checks them against its own. */
  constructor(options: { clientSecret: string; now: () => Date }) {
    this.#clientSecret = options.clientSecret;
    this.#now = options.now;
    this.#server = createServer((request, response) => {
      void this.#handle(request).then(
        ({ status, body }) => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(body));
        },
        (error: unknown) => {
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: String(error) }));
        },
      );
    });
  }

  /** The issuer identifier, such as `http://127.0.0.1:41234`. */
  get url(): string {
    return this.#url;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    this.#url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /**
   * What Google does when the person picks an account: checks the authorization request the farm
   * sent the browser to and returns the code it would send back, with the state as sent.
   */
  authorize(
    location: string,
    account: FakeGoogleAccount,
    claims: Record<string, unknown> = {},
  ): { code: string; state: string } {
    const url = new URL(location);
    if (`${url.origin}${url.pathname}` !== `${this.#url}/authorize`) {
      throw new Error(`Not an authorization request to the fake issuer: ${location}`);
    }
    const query = url.searchParams;
    if (query.get('response_type') !== 'code') throw new Error('Expected response_type=code');
    if (query.get('code_challenge_method') !== 'S256') throw new Error('Expected PKCE with S256');
    const code = randomBytes(16).toString('hex');
    this.#codes.set(code, {
      account,
      clientId: query.get('client_id') ?? '',
      redirectUri: query.get('redirect_uri') ?? '',
      codeChallenge: query.get('code_challenge') ?? '',
      nonce: query.get('nonce') ?? undefined,
      claims,
    });
    return { code, state: query.get('state') ?? '' };
  }

  async #handle(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const path = new URL(request.url ?? '/', this.#url).pathname;
    if (path === '/.well-known/openid-configuration') {
      return {
        status: 200,
        body: {
          issuer: this.#url,
          authorization_endpoint: `${this.#url}/authorize`,
          token_endpoint: `${this.#url}/token`,
          jwks_uri: `${this.#url}/certs`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        },
      };
    }
    if (path === '/certs') {
      const jwk = this.#keys.publicKey.export({ format: 'jwk' });
      return {
        status: 200,
        body: { keys: [{ ...jwk, kid: this.#kid, alg: 'RS256', use: 'sig' }] },
      };
    }
    if (path === '/token' && request.method === 'POST') return this.#token(request);
    return { status: 404, body: { error: 'not_found' } };
  }

  async #token(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
    this.tokenRequests += 1;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    const basic = request.headers.authorization?.match(/^Basic (.+)$/)?.[1];
    const [basicId, basicSecret] =
      basic === undefined
        ? [form.get('client_id'), form.get('client_secret')]
        : Buffer.from(basic, 'base64')
            .toString('utf8')
            .split(':')
            .map((part) => decodeURIComponent(part));
    const invalid = (error: string) => ({ status: 400, body: { error } });
    const issued = this.#codes.get(form.get('code') ?? '');
    // A code works once, as at Google.
    this.#codes.delete(form.get('code') ?? '');
    if (form.get('grant_type') !== 'authorization_code') return invalid('unsupported_grant_type');
    if (issued === undefined) return invalid('invalid_grant');
    if (basicId !== issued.clientId || basicSecret !== this.#clientSecret) {
      return { status: 401, body: { error: 'invalid_client' } };
    }
    if (form.get('redirect_uri') !== issued.redirectUri) return invalid('invalid_grant');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (challenge !== issued.codeChallenge) return invalid('invalid_grant');
    const iat = Math.floor(this.#now().getTime() / 1000);
    const idToken = this.#sign({
      iss: this.#url,
      aud: issued.clientId,
      azp: issued.clientId,
      iat,
      exp: iat + 3600,
      ...(issued.nonce === undefined ? {} : { nonce: issued.nonce }),
      ...issued.account,
      ...issued.claims,
    });
    return {
      status: 200,
      body: {
        access_token: randomBytes(16).toString('hex'),
        token_type: 'Bearer',
        expires_in: 3599,
        scope: 'openid email profile',
        id_token: idToken,
      },
    };
  }

  #sign(claims: Record<string, unknown>): string {
    const header = base64url(JSON.stringify({ alg: 'RS256', kid: this.#kid, typ: 'JWT' }));
    const payload = base64url(JSON.stringify(claims));
    const signature = sign('sha256', Buffer.from(`${header}.${payload}`), this.#keys.privateKey);
    return `${header}.${payload}.${base64url(signature)}`;
  }
}
