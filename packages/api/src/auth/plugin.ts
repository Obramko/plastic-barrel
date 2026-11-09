import { type Clock, withIncludedViews } from '@plastic-barrel/core';
import type { AccountRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { fail } from '../errors.ts';
import type { Permission } from '../permissions.ts';
import { hashToken } from './tokens.ts';

export const SESSION_COOKIE = 'pb_session';

export interface Principal {
  userId: string;
  username: string;
  roles: string[];
  permissions: Set<string>;
  via: 'session' | 'token';
  /** The API token's name when the request came with a token, else null. */
  tokenName: string | null;
  sessionHash: string | null;
}

/**
 * Whether the principal is an extension's token that links chats, which is handed every
 * notification so it can route them to the right people itself (H10).
 */
export function routesNotifications(principal: Principal): boolean {
  return principal.via === 'token' && principal.permissions.has('channels.link');
}

/**
 * A route needs a specific permission, any one of several permissions, any signed-in principal, or
 * nothing (`null`, public).
 */
export type RouteAccess = Permission | readonly Permission[] | 'authenticated' | null;

export interface RouteEntry {
  method: string;
  url: string;
  permission: RouteAccess;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Every registered route with its permission, for audits and tests. */
    routeTable: RouteEntry[];
    /** Resolves the request's credentials again, for long-lived connections. */
    authenticate(request: FastifyRequest): Promise<Principal | null>;
  }
  interface FastifyRequest {
    principal: Principal | null;
  }
  interface FastifyContextConfig {
    /** Required on every route: the permission it needs, 'authenticated', or null for a public route. */
    permission?: RouteAccess;
    /** Marks a WebSocket route; it refuses unauthenticated upgrades in its own preValidation hook. */
    websocket?: boolean;
  }
}

function isWebSocketUpgrade(request: FastifyRequest): boolean {
  const upgrade = String(request.headers.upgrade ?? '').toLowerCase();
  const connection = String(request.headers.connection ?? '').toLowerCase();
  return upgrade === 'websocket' && connection.split(',').some((part) => part.trim() === 'upgrade');
}

async function resolvePrincipal(
  request: FastifyRequest,
  accounts: AccountRepository,
  clock: Clock,
): Promise<Principal | null> {
  const now = clock.now();
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const token = await accounts.findToken(hashToken(header.slice('Bearer '.length).trim()));
    if (token === null) return null;
    const owner = await accounts.getUser(token.userId);
    if (owner === null) return null;
    await accounts.touchToken(token.id, now);
    const ownerPermissions = new Set(owner.permissions);
    return {
      userId: owner.id,
      username: owner.username,
      roles: owner.roles,
      // A token never has more rights than its owner has right now. A write permission it holds
      // includes its view, as on a role (spec 6.2c).
      permissions: new Set(
        withIncludedViews(token.permissions).filter((p) => ownerPermissions.has(p)),
      ),
      via: 'token',
      tokenName: token.name,
      sessionHash: null,
    };
  }
  const cookie = request.cookies[SESSION_COOKIE];
  if (cookie === undefined || cookie === '') return null;
  const sessionHash = hashToken(cookie);
  const session = await accounts.findSession(sessionHash, now);
  if (session === null) return null;
  const user = await accounts.getUser(session.userId);
  if (user === null) return null;
  return {
    userId: user.id,
    username: user.username,
    roles: user.roles,
    permissions: new Set(user.permissions),
    via: 'session',
    tokenName: null,
    sessionHash,
  };
}

/**
 * Authenticates every request and enforces the route's permission. A route registered without
 * `config.permission` is a startup error, so a forgotten check cannot ship (spec 6.1).
 */
export function registerAuth(
  app: FastifyInstance,
  accounts: AccountRepository,
  clock: Clock,
): void {
  app.decorateRequest('principal', null);
  app.decorate('routeTable', [] as RouteEntry[]);
  app.decorate('authenticate', (request: FastifyRequest) =>
    resolvePrincipal(request, accounts, clock),
  );
  app.addHook('onRoute', (route) => {
    const permission = route.config?.permission;
    if (permission === undefined) {
      throw new Error(
        `Route ${String(route.method)} ${route.url} has no permission. Set config.permission (null for public routes).`,
      );
    }
    if (Array.isArray(permission) && permission.length === 0) {
      throw new Error(`Route ${String(route.method)} ${route.url} has an empty permission list.`);
    }
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
      app.routeTable.push({ method: String(method), url: route.url, permission });
    }
  });
  app.addHook('onRequest', async (request, reply) => {
    const permission = request.routeOptions.config?.permission;
    if (permission === undefined) return; // Not found: Fastify answers 404.
    request.principal = await app.authenticate(request);
    if (permission === null) return;
    if (request.principal === null) {
      // Only a genuine upgrade to a route marked as WebSocket is refused later, in that route's
      // preValidation hook: replying from onRequest leaves the upgrade socket open and blocks
      // shutdown (@fastify/websocket). Every other request is refused here.
      if (request.routeOptions.config?.websocket === true && isWebSocketUpgrade(request)) return;
      return reply.code(401).send(fail('authentication_required', 'Authentication required'));
    }
    if (permission === 'authenticated') return;
    const anyOf: readonly Permission[] = typeof permission === 'string' ? [permission] : permission;
    const principal = request.principal;
    if (!anyOf.some((p) => principal.permissions.has(p))) {
      return reply
        .code(403)
        .send(fail('missing_permission', `Missing permission ${anyOf.join(' or ')}`));
    }
  });
}
