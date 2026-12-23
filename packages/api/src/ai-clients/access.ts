import {
  type AccessPart,
  type Clock,
  effectiveSettings,
  type FarmTopic,
  offeredParts,
  shownParts,
} from '@plastic-barrel/core';
import type { AccountRepository, AiClientConnection, AiClientRepository } from '@plastic-barrel/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Principal, RouteEntry } from '../auth/plugin.ts';
import { hashToken } from '../auth/tokens.ts';
import { fail } from '../errors.ts';
import { offeredTopics } from '../questions/facts.ts';
import type { SettingsService } from '../settings.ts';

/** How stale a connection's last use may get before a request writes it again, as for API tokens. */
const TOUCH_MS = 60_000;

export interface AiClientAccessDeps {
  clients: AiClientRepository;
  accounts: AccountRepository;
  settings: SettingsService;
  routes: readonly RouteEntry[];
  clock: Clock;
}

/** An AI client that asks, the person it asks for, and what that person lets it see now. */
export interface AiClientCaller {
  connection: AiClientConnection;
  person: Principal;
  parts: AccessPart[];
  topics: FarmTopic[];
  timeZone: string;
}

/** Who may read the farm over MCP, checked again at every request (MCP design, "Protocol"). */
export class AiClientAccess {
  readonly #deps: AiClientAccessDeps;

  constructor(deps: AiClientAccessDeps) {
    this.#deps = deps;
  }

  async #farm() {
    return effectiveSettings(await this.#deps.settings.farm(), {});
  }

  /** An `onRequest` hook that answers 404 while the feature is off. */
  readonly whenOn = async (_request: FastifyRequest, reply: FastifyReply) => {
    if ((await this.#farm()).aiClientsFeature === 'on') return;
    return reply.code(404).send(fail('feature_off', 'AI clients are switched off on this farm'));
  };

  /** Where clients can sign in through a browser; null when the farm has no such address. */
  async origin(): Promise<string | null> {
    return signInOrigin((await this.#farm()).publicUrl);
  }

  topics(person: Principal): FarmTopic[] {
    return offeredTopics(this.#deps.routes, person.permissions);
  }

  /** The person as a client of theirs acts for them; null when they may not connect clients now. */
  async person(userId: string): Promise<Principal | null> {
    const user = await this.#deps.accounts.getUser(userId);
    if (user === null || user.blockedAt !== null || !user.permissions.includes('ai.connect')) {
      return null;
    }
    return {
      userId: user.id,
      username: user.username,
      roles: user.roles,
      permissions: new Set(user.permissions),
      via: 'token',
      tokenName: null,
      tokenId: null,
      sessionHash: null,
      kiosk: null,
    };
  }

  /** The caller behind a token, or null when the token, or the person's right to it, is gone. */
  async of(authorization: string | undefined): Promise<AiClientCaller | null> {
    const bearer = /^Bearer +(\S+)$/i.exec(authorization ?? '')?.[1];
    if (bearer === undefined) return null;
    const { clients, clock, settings } = this.#deps;
    const now = clock.now();
    const connection = await clients.findByToken(hashToken(bearer), now);
    if (connection === null) return null;
    const person = await this.person(connection.userId);
    if (person === null) return null;
    const used = connection.lastUsedAt?.getTime() ?? 0;
    if (now.getTime() - used >= TOUCH_MS) await clients.touch(connection.id, now);
    const topics = this.topics(person);
    const { timeZone } = await settings.effective(person.userId);
    const parts = shownParts(connection.parts, offeredParts(topics));
    return { connection, person, parts, topics, timeZone };
  }
}

/** Whether an address leads to a program on the reader's own computer. */
export function onThisComputer({ protocol, hostname }: URL): boolean {
  return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
}

/**
 * The farm's address when clients can sign in through it: `https` without a path, or `http` on this
 * computer for development.
 */
export function signInOrigin(publicUrl: string): string | null {
  const url = URL.parse(publicUrl);
  if (url === null || url.pathname !== '/' || url.search !== '' || url.username !== '') return null;
  return url.protocol === 'https:' || onThisComputer(url) ? url.origin : null;
}
