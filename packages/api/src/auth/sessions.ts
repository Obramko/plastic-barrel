import type { Clock } from '@plastic-barrel/core';
import type { AccountRepository } from '@plastic-barrel/db';
import type { FastifyReply } from 'fastify';
import { SESSION_COOKIE, sessionCookieOptions } from './plugin.ts';
import { newToken } from './tokens.ts';

/** How long a person stays signed in, whichever way they signed in. */
export const SESSION_DAYS = 14;

/**
 * Signs the user in on this browser: a new session that lasts `SESSION_DAYS` and its cookie. Every
 * way of signing in a person goes through here, so a session is the same whatever proved who they are.
 */
export async function startSession(
  reply: FastifyReply,
  userId: string,
  deps: { accounts: AccountRepository; clock: Clock; cookieSecure: boolean },
): Promise<void> {
  const session = newToken();
  const expiresAt = new Date(deps.clock.now().getTime() + SESSION_DAYS * 24 * 3600 * 1000);
  await deps.accounts.createSession(userId, session.hash, expiresAt);
  reply.setCookie(
    SESSION_COOKIE,
    session.value,
    sessionCookieOptions(deps.cookieSecure, expiresAt),
  );
}
