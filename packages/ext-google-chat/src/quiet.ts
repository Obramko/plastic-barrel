import type { ChannelLink, FarmEvent, LinkCache } from '@plastic-barrel/channel-kit';
import { type Clock, ringsInQuiet } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The open notifications the core still lists; a night holds far fewer. */
const RECENT = 500;

export interface QuietDigestOptions {
  client: Client;
  links: LinkCache;
  /** Sends the notifications still open for a chat as one message (`Notifier.digest`). */
  digest: (address: string, events: FarmEvent[]) => Promise<boolean>;
  clock: Clock;
  /** How often to look whether a stretch began or ended; a minute by default. */
  pollMs?: number;
  onError?: (error: unknown) => void;
}

/** The stretch the chat's person is quiet in at `now`, or undefined. */
function stretchAt(link: ChannelLink, now: Date): { from: Date; to: Date } | undefined {
  if (link.chatKind !== 'private') return undefined;
  return link.quiet.stretches.find((stretch) => stretch.from <= now && now < stretch.to);
}

/**
 * The end of quiet hours in Google Chat (Google spec 7.7). Chat cannot send a direct message
 * without a sound, so ordinary messages are held while the person is quiet (`ChatOutbox`). When the
 * stretch ends, this sends one message with what is still open for the person: the notifications
 * the core lists as open at that moment, raised since the stretch began (less the chat's grouping
 * window, which a notice raised just before may have waited out in the stretch), without those
 * that rang through it. Nothing is kept but when each stretch began, so a restart loses nothing,
 * and what someone else closed in the night is left out. Nothing open, nothing sent.
 */
export class QuietDigest {
  readonly #options: QuietDigestOptions;
  /** When the stretch each quiet chat is in began, by address. */
  readonly #quietSince = new Map<string, Date>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(options: QuietDigestOptions) {
    this.#options = options;
  }

  /** Looks now and then every `pollMs`. */
  async start(): Promise<void> {
    await this.tick();
    this.#timer = setInterval(() => void this.tick(), this.#options.pollMs ?? 60_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Notes the chats that became quiet and sends the digest of those whose stretch ended. */
  tick(): Promise<void> {
    this.#running ??= this.#look()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #look(): Promise<void> {
    const now = this.#options.clock.now();
    const links = await this.#options.links.all();
    const ended: Array<{ link: ChannelLink; since: Date }> = [];
    for (const link of links) {
      const stretch = stretchAt(link, now);
      const since = this.#quietSince.get(link.address);
      if (stretch !== undefined) {
        if (since === undefined || stretch.from < since) {
          this.#quietSince.set(link.address, stretch.from);
        }
        continue;
      }
      if (since === undefined) continue;
      this.#quietSince.delete(link.address);
      if (link.notify) ended.push({ link, since });
    }
    // A chat that was unlinked in the night is forgotten.
    const known = new Set(links.map((link) => link.address));
    for (const address of this.#quietSince.keys()) {
      if (!known.has(address)) this.#quietSince.delete(address);
    }
    if (ended.length === 0) return;
    const { data } = await this.#options.client.GET('/api/notifications', {
      params: { query: { limit: RECENT } },
    });
    if (data === undefined) throw new Error('Could not read the open notifications');
    for (const { link, since } of ended) {
      const from = since.getTime() - link.groupS * 1000;
      const held = (data as FarmEvent[]).filter(
        (event) =>
          event.closedAt == null &&
          Date.parse(event.createdAt) >= from &&
          // Danger rang through the stretch for a person who kept it ringing.
          !(link.quiet.dangerRings && ringsInQuiet(event.kind, event.reason ?? null)),
      );
      // Oldest first, as they happened.
      held.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      try {
        await this.#options.digest(link.address, held);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }
}
