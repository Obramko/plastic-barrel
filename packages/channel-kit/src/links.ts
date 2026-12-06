import {
  type ChatRouting,
  type ClosedMessages,
  DEFAULT_QUIET_MODES,
  GROUP_SHELVES,
  groupRouting,
  PERSON_SHELVES,
  type QuietModes,
  type ReportKind,
} from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import { type Language, languageOf } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * The settings of a linked group chat (Google spec 6.6, 8.7), with every default filled. Google Chat
 * spaces and Telegram groups keep a day thread by them.
 */
export type GroupSettings = NonNullable<
  paths['/api/channel-links']['get']['responses'][200]['content']['application/json'][number]['settings']
>;

/** What a group chat's settings are when the server sends none (spec 8.7). */
export const DEFAULT_GROUP_SETTINGS: GroupSettings = {
  dayThread: 'on',
  openAt: '07:00',
  replies: ['time_to_go', 'danger', 'presence_trace'],
  mentionOnDanger: 'on_shift',
  headParts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
  locationId: null,
  shelves: { ...GROUP_SHELVES },
  kinds: {},
  quiet: {
    weekly: [],
    dangerRings: true,
    modes: { ...DEFAULT_QUIET_MODES },
    evening: false,
    morning: false,
  },
};

/** A linked chat of one channel, with what its user may do and how to write to it. */
export interface ChannelLink {
  address: string;
  userId: string;
  username: string;
  permissions: string[];
  /** The chat's language code when it was linked. Message texts follow `language`. */
  locale: string | null;
  chatKind: 'private' | 'group';
  /**
   * Whether new notifications, visit announcements, reminders and questions go to the chat (Google
   * spec 6.1). Off, the chat stays linked: commands and buttons still work.
   */
  notify: boolean;
  /**
   * The person's own id in the channel (the Telegram user id, `users/{id}` in Google Chat), for a
   * private chat; null for a group. A press in a group finds the presser's own link by it (Google
   * spec 6.3).
   */
  actor: string | null;
  /** The chat's name as the channel reported it when it was linked, such as a space's; or null. */
  title: string | null;
  /** The settings of a group chat; null for a private chat. */
  settings: GroupSettings | null;
  /** What to write in: the user's language in a private chat, the farm's in a group (spec 4.8.4a). */
  language: Language;
  /** The time zone to write times in, by the same rule as `language`. */
  timeZone: string;
  /** How long the chat collects notifications into one message, in seconds, by the same rule. */
  groupS: number;
  /** What to do with a sent message once its notification closed, by the same rule. */
  closedMessages: ClosedMessages;
  /**
   * The quiet hours of the chat (spec 4.8.3a, release spec 5.5), its person's or the group's own:
   * the stretches of the next two days, whether danger to the hardware still rings, what each shelf
   * does in them, and the reports due from two hours ago on.
   */
  quiet: {
    stretches: Array<{ from: Date; to: Date }>;
    dangerRings: boolean;
    modes: QuietModes;
    reports: Array<{ kind: ReportKind; at: Date; from: Date; to: Date }>;
  };
  /**
   * What the chat gets of each shelf and kind of notifications (release spec 5.2 to 5.4), as the
   * server resolved it; the defaults of a person or a group from an older server.
   */
  routing: ChatRouting;
}

/** A link's quiet hours with dates; an older server sends none, which means never quiet. */
function quietOf(link: {
  quiet?: {
    stretches: Array<{ from: string; to: string }>;
    dangerRings: boolean;
    modes?: QuietModes;
    reports?: Array<{ kind: ReportKind; at: string; from: string; to: string }>;
  };
}): ChannelLink['quiet'] {
  const modes = { ...DEFAULT_QUIET_MODES };
  if (link.quiet === undefined) return { stretches: [], dangerRings: true, modes, reports: [] };
  return {
    stretches: link.quiet.stretches.map((stretch) => ({
      from: new Date(stretch.from),
      to: new Date(stretch.to),
    })),
    dangerRings: link.quiet.dangerRings,
    modes: link.quiet.modes ?? modes,
    reports: (link.quiet.reports ?? []).map((report) => ({
      kind: report.kind,
      at: new Date(report.at),
      from: new Date(report.from),
      to: new Date(report.to),
    })),
  };
}

/**
 * The linked chats of one channel with each user's current permissions, language and grouping
 * window, and the farm's grouping window, fetched from the core and cached briefly. Everything is re-read at least every `ttlMs`, so
 * a user who loses a permission stops getting messages and a changed setting applies without a bot
 * restart.
 */
export class LinkCache {
  readonly #client: Client;
  readonly #ttlMs: number;
  readonly #channel: string;
  #links: ChannelLink[] = [];
  #farmGroupS = 0;
  #fetchedAt = Number.NEGATIVE_INFINITY;

  constructor(client: Client, ttlMs: number, channel: string) {
    this.#client = client;
    this.#ttlMs = ttlMs;
    this.#channel = channel;
  }

  /** The channel whose chats these are, such as `telegram`. */
  get channel(): string {
    return this.#channel;
  }

  invalidate(): void {
    this.#fetchedAt = Number.NEGATIVE_INFINITY;
  }

  async all(): Promise<ChannelLink[]> {
    await this.#refresh();
    return this.#links;
  }

  /** The farm's grouping window, in seconds, for what the farm collects as a whole, such as visits. */
  async farmGroupS(): Promise<number> {
    await this.#refresh();
    return this.#farmGroupS;
  }

  async #refresh(): Promise<void> {
    if (performance.now() - this.#fetchedAt <= this.#ttlMs) return;
    const [links, settings] = await Promise.all([
      this.#client.GET('/api/channel-links', { params: { query: { channel: this.#channel } } }),
      this.#client.GET('/api/settings'),
    ]);
    if (links.data === undefined) throw new Error('Could not load channel links');
    if (settings.data === undefined) throw new Error('Could not load settings');
    this.#links = links.data.map((link) => ({
      address: link.address,
      userId: link.userId,
      username: link.username,
      permissions: link.permissions,
      locale: link.locale,
      chatKind: link.chatKind,
      // An older server knows no switch: every chat hears everything.
      notify: link.notify ?? true,
      actor: link.actor ?? null,
      title: link.title ?? null,
      settings: link.chatKind === 'group' ? (link.settings ?? DEFAULT_GROUP_SETTINGS) : null,
      routing:
        link.routing ??
        (link.chatKind === 'group'
          ? groupRouting({})
          : { shelves: { ...PERSON_SHELVES }, kinds: {} }),
      language: languageOf(link.language),
      timeZone: link.timeZone,
      groupS: link.groupS,
      closedMessages: link.closedMessages,
      quiet: quietOf(link),
    }));
    this.#farmGroupS = settings.data.farm.notificationGroupS;
    this.#fetchedAt = performance.now();
  }

  async get(address: string): Promise<ChannelLink | null> {
    return (await this.all()).find((link) => link.address === address) ?? null;
  }

  /** The private chat of the person with this id in the channel, or null. */
  async byActor(actor: string): Promise<ChannelLink | null> {
    return (
      (await this.all()).find((link) => link.chatKind === 'private' && link.actor === actor) ?? null
    );
  }
}

/**
 * The path and query that make the core act for the person who pressed: their own private chat, or
 * in a group the group with their id in the channel as `actor` (Google spec 6.3).
 */
export function pressParams<P extends object>(
  channel: string,
  chat: ChannelLink,
  sender: ChannelLink,
  path: P,
): { path: { channel: string; address: string } & P; query: { actor?: string } } {
  const inGroup = chat.chatKind === 'group' && sender.actor !== null;
  return {
    path: { channel, address: inGroup ? chat.address : sender.address, ...path },
    query: inGroup && sender.actor !== null ? { actor: sender.actor } : {},
  };
}
