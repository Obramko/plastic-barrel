import type { Clock } from '@plastic-barrel/core';
import type { PasswordResetRepository } from '@plastic-barrel/db';
import { newToken } from './tokens.ts';

const MINUTE = 60_000;

/** How long a reset link sent to a chat works: the person asked for it a moment ago. */
export const CHAT_LINK_MS = 15 * MINUTE;
/** How long a link works that somebody passes on by hand. */
export const HANDED_LINK_MS = 60 * MINUTE;

/** A person's own reset links from their chat, in an hour. */
const CHAT_LINKS_PER_HOUR = 3;

export interface ResetLink {
  /**
   * The link without the farm's address. The token sits after `#`, so browsers never send it: it
   * stays out of access logs and away from messengers that open links to draw a preview.
   */
  path: string;
  expiresAt: Date;
}

/** Makes a one-time link that sets a new password for the user; their earlier link stops working. */
export async function makeResetLink(
  deps: { passwordResets: PasswordResetRepository; clock: Clock },
  userId: string,
  lifeMs: number,
): Promise<ResetLink> {
  const token = newToken();
  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + lifeMs);
  await deps.passwordResets.create(userId, token.hash, now, expiresAt);
  return { path: `/reset-password#${token.value}`, expiresAt };
}

/**
 * Counts the links each person asked for from a chat, in memory, so a bot that repeats itself or a
 * token in the wrong hands cannot flood a chat. A restart clears the counts.
 */
export class ChatLinkLimit {
  readonly #clock: Clock;
  readonly #asked = new Map<string, number[]>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Takes one of the person's links; the seconds to wait when none is left, else null. */
  take(userId: string): number | null {
    const now = this.#clock.now().getTime();
    const recent = (this.#asked.get(userId) ?? []).filter((at) => at > now - 60 * MINUTE);
    const [oldest] = recent;
    if (oldest !== undefined && recent.length >= CHAT_LINKS_PER_HOUR) {
      return Math.ceil((oldest + 60 * MINUTE - now) / 1000);
    }
    this.#asked.set(userId, [...recent, now]);
    return null;
  }
}
