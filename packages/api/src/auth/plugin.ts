import { type Clock, withIncludedViews } from '@plastic-barrel/core';
import type { AccountRepository, KioskIdentity, KioskKind } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { fail } from '../errors.ts';
import { BOARD_PERMISSIONS, KIOSK_PERMISSIONS, type Permission } from '../permissions.ts';
import { hashToken } from './tokens.ts';

export const SESSION_COOKIE = 'pb_session';

const DAY_MS = 24 * 3600 * 1000;

/**
 * How stale a token's last use may get before a request writes it again. A bot asks many times a
 * minute; writing every request kept the database busy for nothing (load test of 30.11, finding 4).
 */
const TOKEN_TOUCH_MS = 60_000;

/** A screen signed in as a kiosk (kiosk design, section 4). */
export interface KioskPrincipal extends KioskIdentity {
  screenId: string;
  screenName: string;
  /** When this request moved the session's expiry, the new one, so the cookie is sent again. */
  renewedUntil: Date | null;
}

/** What the auth plugin needs to sign kiosk screens in; without it, no session is a kiosk. */
export interface KioskAuth {
  /** The screen behind a session, or null for a person's session. */
  findScreen(
    sessionHash: string,
  ): Promise<{ screenId: string; screenName: string; kiosk: KioskIdentity } | null>;
  /** Whether the user is a kiosk; a kiosk's session that is not a screen's gives nothing. */
  isKiosk(userId: string): Promise<boolean>;
  /** How many days without contact the kiosk's screens stay signed in. */
  sessionDays(kioskId: string): Promise<number>;
  /** Moves a screen's expiry; answers whether it wrote (at most once a minute). */
  touchScreen(sessionHash: string, now: Date, expiresAt: Date): Promise<boolean>;
}

export interface Principal {
  userId: string;
  username: string;
  roles: string[];
  permissions: Set<string>;
  via: 'session' | 'token';
  /** Set when the person asked for it in a chat, so that logs say so. */
  actsVia?: 'bot';
  /** The API token's name when the request came with a token, else null. */
  tokenName: string | null;
  /** The API token's id when the request came with a token, else null. */
  tokenId: string | null;
  sessionHash: string | null;
  /**
   * Set when the session is a kiosk screen. Its permissions are cut to what a kiosk may hold, and it
   * reaches only routes marked `config.kiosk` (kiosk design, section 1).
   */
  kiosk: KioskPrincipal | null;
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
  /** Whether a kiosk screen may call it. */
  kiosk: boolean;
  /** What a kiosk screen needs here in place of `permission`, when the route says. */
  kioskPermission?: Permission;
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
    /**
     * A kiosk screen may call the route (kiosk design, section 5): what a screen at the printers
     * needs and nothing more. A kiosk calling any other route that needs sign-in gets 403
     * `kiosk_forbidden`, whatever its roles hold. The route's permission still applies.
     */
    kiosk?: boolean;
    /**
     * What a kiosk screen needs here in place of `permission`, on a route marked `kiosk`. It lets a
     * screen do one narrow thing that a permission no kiosk may hold covers for people: taking a
     * camera lease needs `lights.use` from a person and `printers.view` from a kiosk (owner,
     * 21 Dec 2026). The kiosk gets nothing else of that permission.
     */
    kioskPermission?: Permission;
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
  kiosks: KioskAuth | null,
): Promise<Principal | null> {
  const now = clock.now();
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const token = await accounts.findToken(hashToken(header.slice('Bearer '.length).trim()));
    if (token === null) return null;
    const owner = await accounts.getUser(token.userId);
    if (owner === null || owner.blockedAt !== null) return null;
    if (token.lastUsedAt === null || now.getTime() - token.lastUsedAt.getTime() >= TOKEN_TOUCH_MS)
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
      tokenId: token.id,
      sessionHash: null,
      kiosk: null,
    };
  }
  const cookie = request.cookies[SESSION_COOKIE];
  if (cookie === undefined || cookie === '') return null;
  const sessionHash = hashToken(cookie);
  const session = await accounts.findSession(sessionHash, now);
  if (session === null) return null;
  const user = await accounts.getUser(session.userId);
  if (user === null || user.blockedAt !== null) return null;
  const screen = kiosks === null ? null : await kiosks.findScreen(sessionHash);
  // A kiosk signs in only as a screen. Any other session of a kiosk user, however it came about,
  // would carry the kiosk's roles uncut, so it gives nothing.
  if (screen === null && kiosks !== null && (await kiosks.isKiosk(user.id))) return null;
  if (screen === null) {
    return {
      userId: user.id,
      username: user.username,
      roles: user.roles,
      permissions: new Set(user.permissions),
      via: 'session',
      tokenName: null,
      tokenId: null,
      sessionHash,
      kiosk: null,
    };
  }
  // A screen's session lasts while it is in use: every contact moves its expiry (kiosk design,
  // section 4), written at most once a minute.
  const days = await (kiosks as KioskAuth).sessionDays(screen.kiosk.id);
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  const renewed = await (kiosks as KioskAuth).touchScreen(sessionHash, now, expiresAt);
  return {
    userId: user.id,
    username: user.username,
    roles: user.roles,
    permissions: new Set(kioskPermissions(screen.kiosk.kind, user.permissions)),
    via: 'session',
    tokenName: null,
    tokenId: null,
    sessionHash,
    kiosk: {
      ...screen.kiosk,
      screenId: screen.screenId,
      screenName: screen.screenName,
      renewedUntil: renewed ? expiresAt : null,
    },
  };
}

/**
 * A kiosk's permissions: its roles' permissions cut to what a kiosk may hold, and to `printers.view`
 * on a display board (kiosk design, section 1).
 */
export function kioskPermissions(kind: KioskKind, permissions: Iterable<string>): string[] {
  const cap = kind === 'board' ? BOARD_PERMISSIONS : KIOSK_PERMISSIONS;
  return [...permissions].filter((p) => cap.has(p as Permission)).sort();
}

/** How the session cookie is set; the same at sign-in and when a kiosk screen's session renews. */
export function sessionCookieOptions(secure: boolean, expires: Date) {
  return { httpOnly: true, sameSite: 'lax' as const, secure, path: '/', expires };
}

/**
 * Authenticates every request and enforces the route's permission. A route registered without
 * `config.permission` is a startup error, so a forgotten check cannot ship (spec 6.1).
 */
export function registerAuth(
  app: FastifyInstance,
  accounts: AccountRepository,
  clock: Clock,
  options: {
    kiosks?: KioskAuth;
    cookieSecure?: boolean;
    /** The person a read the server makes to itself runs as; null for every other request. */
    readerOf?: (request: FastifyRequest) => Principal | null;
  } = {},
): void {
  const kiosks = options.kiosks ?? null;
  app.decorateRequest('principal', null);
  app.decorate('routeTable', [] as RouteEntry[]);
  app.decorate('authenticate', (request: FastifyRequest) =>
    resolvePrincipal(request, accounts, clock, kiosks),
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
      app.routeTable.push({
        method: String(method),
        url: route.url,
        permission,
        kiosk: route.config?.kiosk === true,
        ...(route.config?.kioskPermission === undefined
          ? {}
          : { kioskPermission: route.config.kioskPermission }),
      });
    }
  });
  app.addHook('onRequest', async (request, reply) => {
    const permission = request.routeOptions.config?.permission;
    if (permission === undefined) return; // Not found: Fastify answers 404.
    request.principal = options.readerOf?.(request) ?? (await app.authenticate(request));
    const until = request.principal?.kiosk?.renewedUntil;
    if (until != null) {
      reply.setCookie(
        SESSION_COOKIE,
        request.cookies[SESSION_COOKIE] ?? '',
        sessionCookieOptions(options.cookieSecure ?? false, until),
      );
    }
    if (permission === null) return;
    if (request.principal === null) {
      // Only a genuine upgrade to a route marked as WebSocket is refused later, in that route's
      // preValidation hook: replying from onRequest leaves the upgrade socket open and blocks
      // shutdown (@fastify/websocket). Every other request is refused here.
      if (request.routeOptions.config?.websocket === true && isWebSocketUpgrade(request)) return;
      return reply.code(401).send(fail('authentication_required', 'Authentication required'));
    }
    if (request.principal.kiosk !== null && request.routeOptions.config?.kiosk !== true) {
      return reply
        .code(403)
        .send(fail('kiosk_forbidden', 'This is not available on a kiosk screen'));
    }
    const principal = request.principal;
    const needed =
      (principal.kiosk === null ? undefined : request.routeOptions.config?.kioskPermission) ??
      permission;
    if (needed === 'authenticated') return;
    const anyOf: readonly Permission[] = typeof needed === 'string' ? [needed] : needed;
    if (!anyOf.some((p) => principal.permissions.has(p))) {
      return reply
        .code(403)
        .send(fail('missing_permission', `Missing permission ${anyOf.join(' or ')}`));
    }
  });
}
