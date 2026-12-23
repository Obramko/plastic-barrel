import { createHash } from 'node:crypto';
import { type AccessPart, type Clock, offeredParts, shownParts } from '@plastic-barrel/core';
import type { AiClientRepository, NewClientToken } from '@plastic-barrel/db';
import type { Principal } from '../auth/plugin.ts';
import { hashToken, newToken } from '../auth/tokens.ts';
import { type AiClientAccess, onThisComputer } from './access.ts';
import { type ClientDocuments, matchesReturn } from './client-document.ts';

const CODE_MS = 60_000;
/** How many sign-ins may be under way at once; the oldest goes first. */
const CODES_MAX = 1000;
const ACCESS_S = 3600;
const REFRESH_MS = 90 * 24 * 3600_000;
/** How long a used refresh token still works: a client may ask twice at once or lose the answer. */
const GRACE_MS = 60_000;

/** The parameters an AI client sends a person to `/authorize` with (RFC 6749, 7636 and 8707). */
export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  resource?: string;
}

export interface AskingClient {
  /** Its own claim. */
  name: string;
  /** The host that vouches for the name: the farm read the client's document there. */
  host: string;
  /** Where the person's answer goes. */
  returnHost: string;
  /** A program on the person's own computer, which could claim any name. */
  local: boolean;
}

/** `ask`: the person decides. `page_error`: nobody is sent anywhere. `client_error`: the client hears. */
export type SignInCheck =
  | { kind: 'ask'; client: AskingClient }
  | { kind: 'page_error'; code: 'client_unreadable' | 'return_mismatch' }
  | { kind: 'client_error'; redirectTo: string };

export type Trade =
  | { ok: true; accessToken: string; refreshToken: string; expiresIn: number }
  | {
      ok: false;
      error: 'invalid_request' | 'invalid_grant' | 'invalid_target' | 'unsupported_grant_type';
    };

/** An answer on its way to the client, until it trades the code for tokens. */
interface Code {
  clientId: string;
  redirectUri: string;
  challenge: string;
  userId: string;
  name: string;
  returnHost: string;
  local: boolean;
  parts: AccessPart[];
  /** When the farm forgets it. */
  until: number;
  /** The connection it made, once it was used. */
  made: Promise<{ id: string }> | null;
}

const refused = (error: Extract<Trade, { ok: false }>['error']): Trade => ({ ok: false, error });

export interface ClientSignInDeps {
  access: AiClientAccess;
  clients: AiClientRepository;
  documents: ClientDocuments;
  clock: Clock;
  /** Writes to the server's log what became of a connection, without any key. */
  record: (what: string, whose: { person: string; client: string }) => void;
}

const USED_TWICE =
  'An AI client was disconnected: its key was used twice, so someone may have copied it';

/** Signs AI clients in through a page of the farm (MCP design, "Signing a client in"). */
export class ClientSignIn {
  readonly #deps: ClientSignInDeps;
  /** By the hash of the code. */
  readonly #codes = new Map<string, Code>();

  constructor(deps: ClientSignInDeps) {
    this.#deps = deps;
  }

  async check(params: AuthorizeParams): Promise<SignInCheck> {
    const origin = await this.#deps.access.origin();
    const { client_id, redirect_uri } = params;
    if (origin === null || client_id === undefined || redirect_uri === undefined) {
      return { kind: 'page_error', code: 'return_mismatch' };
    }
    const document = await this.#deps.documents.read(client_id);
    if (document === null) return { kind: 'page_error', code: 'client_unreadable' };
    if (!matchesReturn(document.redirectUris, redirect_uri)) {
      return { kind: 'page_error', code: 'return_mismatch' };
    }
    // From here on the address belongs to the client, so it hears of its own mistakes.
    const wrong =
      params.response_type !== 'code'
        ? 'unsupported_response_type'
        : params.code_challenge_method !== 'S256' ||
            !/^[\w-]{43}$/.test(params.code_challenge ?? '')
          ? 'invalid_request'
          : isFarm(params.resource, origin)
            ? null
            : 'invalid_target';
    if (wrong !== null) {
      return { kind: 'client_error', redirectTo: back(params, origin, { error: wrong }) };
    }
    const returns = new URL(redirect_uri);
    return {
      kind: 'ask',
      client: {
        name: document.name,
        host: new URL(client_id).hostname,
        returnHost: returns.hostname,
        local: onThisComputer(returns),
      },
    };
  }

  /**
   * The person's answer, null for a refusal: where their browser goes next, or why the farm did not
   * take it: the client could not be checked, or none of the chosen parts is theirs to give.
   */
  async answer(
    params: AuthorizeParams,
    person: Principal,
    chosen: readonly string[] | null,
  ): Promise<{ redirectTo: string } | { refused: 'client_unchecked' | 'permissions_not_held' }> {
    const checked = await this.check(params);
    if (checked.kind === 'client_error') return { redirectTo: checked.redirectTo };
    const origin = await this.#deps.access.origin();
    if (checked.kind === 'page_error' || origin === null) return { refused: 'client_unchecked' };
    if (chosen === null) return { redirectTo: back(params, origin, { error: 'access_denied' }) };
    const parts = shownParts(chosen, offeredParts(this.#deps.access.topics(person)));
    if (parts.length === 0) return { refused: 'permissions_not_held' };
    this.#forget();
    const oldest = this.#codes.keys().next();
    if (this.#codes.size >= CODES_MAX && !oldest.done) this.#codes.delete(oldest.value);
    const code = newToken();
    const { name, returnHost, local } = checked.client;
    this.#codes.set(code.hash, {
      clientId: params.client_id as string,
      redirectUri: params.redirect_uri as string,
      challenge: params.code_challenge as string,
      userId: person.userId,
      name,
      returnHost,
      local,
      parts,
      until: this.#now() + CODE_MS,
      made: null,
    });
    return { redirectTo: back(params, origin, { code: code.value }) };
  }

  /** What `/oauth/token` answers to a client's form. */
  async trade(form: Readonly<Record<string, string>>): Promise<Trade> {
    const origin = await this.#deps.access.origin();
    if (origin === null || form.client_id === undefined) return refused('invalid_request');
    if (!isFarm(form.resource, origin)) return refused('invalid_target');
    if (form.grant_type === 'authorization_code') return this.#tradeCode(form);
    if (form.grant_type === 'refresh_token') return this.#refresh(form);
    return refused(form.grant_type === undefined ? 'invalid_request' : 'unsupported_grant_type');
  }

  async #tradeCode(form: Readonly<Record<string, string>>): Promise<Trade> {
    const { code: value, code_verifier, redirect_uri, client_id } = form;
    if (value === undefined || code_verifier === undefined || redirect_uri === undefined) {
      return refused('invalid_request');
    }
    this.#forget();
    const code = this.#codes.get(hashToken(value));
    const challenge = createHash('sha256').update(code_verifier).digest('base64url');
    if (
      code === undefined ||
      code.clientId !== client_id ||
      code.redirectUri !== redirect_uri ||
      code.challenge !== challenge
    ) {
      return refused('invalid_grant');
    }
    if (code.made !== null) {
      // Someone else has the code too, and nobody can tell which of the two is the client.
      const made = await code.made.catch(() => null);
      if (made !== null) {
        await this.#deps.clients.drop(made.id);
        await this.#record(USED_TWICE, code.userId, code.clientId);
      }
      return refused('invalid_grant');
    }
    const { access, clients, clock } = this.#deps;
    const { tokens, trade } = this.#pair();
    const make = async () => {
      if ((await access.person(code.userId)) === null) throw new NotTheirs();
      return clients.create(
        {
          userId: code.userId,
          kind: 'oauth',
          name: code.name,
          clientId: code.clientId,
          returnHost: code.returnHost,
          parts: code.parts,
        },
        tokens,
        clock.now(),
        // Programs on a computer share one id between computers, so there each stays.
        !code.local,
      );
    };
    // Marked before anything is awaited, so that a second trade at the same moment finds it used.
    code.made = make();
    code.until = this.#now() + CODE_MS;
    try {
      await code.made;
    } catch (error) {
      if (error instanceof NotTheirs) return refused('invalid_grant');
      throw error;
    }
    await this.#record('An AI client connected', code.userId, code.clientId);
    return trade;
  }

  async #refresh({ refresh_token, client_id }: Readonly<Record<string, string>>): Promise<Trade> {
    if (refresh_token === undefined || client_id === undefined) return refused('invalid_request');
    const { tokens, trade } = this.#pair();
    const outcome = await this.#deps.clients.refresh(
      hashToken(refresh_token),
      client_id,
      tokens,
      this.#deps.clock.now(),
      GRACE_MS,
    );
    if (outcome === 'refreshed') return trade;
    if (outcome !== 'unknown') await this.#record(USED_TWICE, outcome.endedOf, client_id);
    return refused('invalid_grant');
  }

  async #record(what: string, userId: string, client: string): Promise<void> {
    const person = await this.#deps.access.person(userId);
    this.#deps.record(what, { person: person?.username ?? userId, client });
  }

  #pair(): { tokens: NewClientToken[]; trade: Trade } {
    const now = this.#now();
    const access = newToken();
    const refresh = newToken();
    return {
      tokens: [
        { hash: access.hash, kind: 'access', expiresAt: new Date(now + ACCESS_S * 1000) },
        { hash: refresh.hash, kind: 'refresh', expiresAt: new Date(now + REFRESH_MS) },
      ],
      trade: {
        ok: true,
        accessToken: access.value,
        refreshToken: refresh.value,
        expiresIn: ACCESS_S,
      },
    };
  }

  #now(): number {
    return this.#deps.clock.now().getTime();
  }

  #forget(): void {
    const now = this.#now();
    for (const [hash, { until }] of this.#codes) if (until <= now) this.#codes.delete(hash);
  }
}

/** The person lost their right to connect clients between the answer and the trade. */
class NotTheirs extends Error {}

/** Whether a client that names what it wants to open names this farm. */
function isFarm(resource: string | undefined, origin: string): boolean {
  return resource === undefined || resource.replace(/\/$/, '') === `${origin}/mcp`;
}

/** The client's return address with the outcome, its own `state` and who answers (RFC 9207). */
function back(params: AuthorizeParams, origin: string, outcome: Record<string, string>): string {
  const url = new URL(params.redirect_uri as string);
  for (const [name, value] of Object.entries(outcome)) url.searchParams.set(name, value);
  if (params.state !== undefined) url.searchParams.set('state', params.state);
  url.searchParams.set('iss', origin);
  return url.href;
}
