import type { FarmNotification, NotificationKind } from './hooks.ts';
import { routeOf, type Shelf } from './notification-route.ts';

/**
 * How a chat gets the notifications of a shelf or a kind (release spec 5.2): with a sound where the
 * kind rings, without a sound, or not at all.
 */
export type Delivery = 'ring' | 'silent' | 'off';

export const DELIVERIES: readonly Delivery[] = ['ring', 'silent', 'off'];

/** The shelves a chat can get; the log stays in the app. */
export type ChatShelf = Exclude<Shelf, 'log'>;

export const CHAT_SHELVES: readonly ChatShelf[] = ['now', 'visit', 'dispatcher'];

/** The messaging channels a notification can go to, by the id their links carry. */
export type ChatChannel = 'telegram' | 'google-chat';

export const CHAT_CHANNELS: readonly ChatChannel[] = ['telegram', 'google-chat'];

/**
 * The channels a person's notifications go to: the messengers, and `push`, the installed web app on
 * the person's own devices (Web Push spec). Group chats and reports know only the messengers.
 */
export type NotifyChannel = ChatChannel | 'push';

export const NOTIFY_CHANNELS: readonly NotifyChannel[] = [...CHAT_CHANNELS, 'push'];

/** What one chat gets: a delivery per shelf, and the kinds that override their shelf. */
export interface ChatRouting {
  shelves: Record<ChatShelf, Delivery>;
  kinds: Record<string, Delivery>;
}

/**
 * What a person's chats get when nobody set anything (release spec 5.6): what stands still and
 * what the dispatcher must hear; "print finished" stays in the visit message.
 */
export const PERSON_SHELVES: Readonly<Record<ChatShelf, Delivery>> = {
  now: 'ring',
  visit: 'off',
  dispatcher: 'ring',
};

/** What a group chat gets when nobody set anything: only what stands still, as before. */
export const GROUP_SHELVES: Readonly<Record<ChatShelf, Delivery>> = {
  now: 'ring',
  visit: 'off',
  dispatcher: 'off',
};

/** The farm and person setting that holds the delivery of a shelf in a channel. */
export type ShelfSettingKey =
  | 'notifyNowTelegram'
  | 'notifyVisitTelegram'
  | 'notifyDispatcherTelegram'
  | 'notifyNowGoogleChat'
  | 'notifyVisitGoogleChat'
  | 'notifyDispatcherGoogleChat'
  | 'notifyNowPush'
  | 'notifyVisitPush'
  | 'notifyDispatcherPush';

const SHELF_WORDS: Record<ChatShelf, string> = {
  now: 'Now',
  visit: 'Visit',
  dispatcher: 'Dispatcher',
};
const CHANNEL_WORDS: Record<NotifyChannel, string> = {
  telegram: 'Telegram',
  'google-chat': 'GoogleChat',
  push: 'Push',
};

/** The setting key of a shelf in a channel, such as `notifyNowTelegram`. */
export function shelfSettingKey(shelf: ChatShelf, channel: NotifyChannel): ShelfSettingKey {
  return `notify${SHELF_WORDS[shelf]}${CHANNEL_WORDS[channel]}` as ShelfSettingKey;
}

export const SHELF_SETTING_KEYS: readonly ShelfSettingKey[] = NOTIFY_CHANNELS.flatMap((channel) =>
  CHAT_SHELVES.map((shelf) => shelfSettingKey(shelf, channel)),
);

/** One kind that a chat gets apart from its shelf, such as "Printer offline: silent in Telegram". */
export interface KindOverride {
  kind: string;
  channel: NotifyChannel;
  delivery: Delivery;
}

const OVERRIDE = /^([a-z_]+):([a-z-]+)=([a-z]+)$/;

/**
 * The kind overrides a `notifyKinds` value holds: `kind:channel=delivery` entries separated by
 * commas, such as `printer_offline:telegram=silent`; null when the text is not that.
 */
export function parseKindOverrides(text: string): KindOverride[] | null {
  if (text === '') return [];
  const out: KindOverride[] = [];
  const seen = new Set<string>();
  for (const entry of text.split(',')) {
    const match = OVERRIDE.exec(entry);
    if (match === null) return null;
    const [, kind = '', channel = '', delivery = ''] = match;
    if (!(NOTIFY_CHANNELS as readonly string[]).includes(channel)) return null;
    if (!(DELIVERIES as readonly string[]).includes(delivery)) return null;
    const key = `${kind}:${channel}`;
    if (seen.has(key)) return null;
    seen.add(key);
    out.push({ kind, channel: channel as NotifyChannel, delivery: delivery as Delivery });
  }
  return out;
}

/** Whether `text` is a valid `notifyKinds` value. */
export function isKindOverrides(text: string): boolean {
  return parseKindOverrides(text) !== null;
}

/** The `notifyKinds` text of a list of overrides. */
export function formatKindOverrides(overrides: readonly KindOverride[]): string {
  return overrides
    .map((override) => `${override.kind}:${override.channel}=${override.delivery}`)
    .join(',');
}

/** The settings a person's routing is read from, at one level. */
export type RoutingValues = Partial<Record<ShelfSettingKey, Delivery> & { notifyKinds: string }>;

/**
 * What a person gets in `channel` (release spec 5.3): each shelf from the person's own
 * value, else the farm's, else `PERSON_SHELVES`. Kind overrides of the farm and the person add
 * up, the person's winning for the same kind; an override wins over its shelf.
 */
export function personRouting(
  channel: NotifyChannel,
  farm: RoutingValues,
  own: RoutingValues,
): ChatRouting {
  const shelves = { ...PERSON_SHELVES };
  for (const shelf of CHAT_SHELVES) {
    const key = shelfSettingKey(shelf, channel);
    shelves[shelf] = own[key] ?? farm[key] ?? shelves[shelf];
  }
  const kinds: Record<string, Delivery> = {};
  for (const values of [farm, own]) {
    for (const override of parseKindOverrides(values.notifyKinds ?? '') ?? []) {
      if (override.channel === channel) kinds[override.kind] = override.delivery;
    }
  }
  return { shelves, kinds };
}

/** What a group chat stores of its routing: shelves and kinds, any left out. */
export interface GroupRoutingValues {
  shelves?: Partial<Record<ChatShelf, Delivery>>;
  kinds?: Record<string, Delivery>;
}

/** What a group chat gets (release spec 5.4): its own values, else `GROUP_SHELVES`. */
export function groupRouting(values: GroupRoutingValues): ChatRouting {
  return {
    shelves: { ...GROUP_SHELVES, ...values.shelves },
    kinds: { ...values.kinds },
  };
}

/**
 * Whether and how a chat with `routing` gets a notification of `kind` on `shelf`. `rings` says
 * whether the notification rings by its route; a shelf set to "with sound" keeps that, a kind set to
 * "with sound" always rings. A notification with no chat shelf, from a server before routes, goes
 * as it comes.
 */
export function chatDelivery(
  routing: ChatRouting,
  notification: { kind: string; shelf: string | null | undefined },
  rings: boolean,
): Delivery {
  const own = routing.kinds[notification.kind];
  if (own !== undefined) return own;
  const shelf = CHAT_SHELVES.find((candidate) => candidate === notification.shelf);
  if (shelf === undefined) return notification.shelf === 'log' ? 'off' : rings ? 'ring' : 'silent';
  const delivery = routing.shelves[shelf];
  return delivery === 'ring' && !rings ? 'silent' : delivery;
}

/**
 * Whether a notification is for this person in a channel of their own (H10): one of its recipients,
 * or anyone when it names nobody, unless it stays out of private channels or the person was not on
 * shift when it was created (spec 4.8.9).
 */
export function isForPerson(
  notification: Pick<FarmNotification, 'recipientIds' | 'toPrivateChats' | 'privateChatIds'>,
  userId: string,
): boolean {
  if (!notification.toPrivateChats) return false;
  const { recipientIds } = notification;
  const onShift = notification.privateChatIds ?? null;
  return (
    (recipientIds === null || recipientIds.includes(userId)) &&
    (onShift === null || onShift.includes(userId))
  );
}

/**
 * How a chat or a person with `routing` gets a notification (release spec 5.2): off, silent or with a sound.
 * One whose raiser picked the people goes as raised, but for one that keeps to its shelf (`byShelf`). A shelf with sound keeps a quiet route quiet,
 * as the dispatcher's message about a printer offline while idle.
 */
export function notificationDelivery(
  routing: ChatRouting,
  notification: { kind: string; reason?: string | null; shelf?: string | null },
): Delivery {
  const { kind, reason = null, shelf } = notification;
  const route = routeOf(kind, reason, { printing: shelf === 'now' });
  if (route.ownAudience && route.byShelf !== true) return 'ring';
  return chatDelivery(
    routing,
    { kind, shelf: shelf ?? null },
    !(shelf === 'dispatcher' && !route.ring),
  );
}

/**
 * The kinds a person may set apart from their shelf, with the shelf each lands on when nothing
 * else decides (notifications design section 9). Kinds that stay in the app and those whose raiser
 * picks the people are left out, but for `sent_to_repair`, which its people may turn off
 * (clear-to-repair spec 7).
 */
const OVERRIDABLE_KINDS: readonly NotificationKind[] = [
  'print_finished',
  'print_failed',
  'print_cancelled',
  'print_paused',
  'filament_change_needed',
  'needs_check',
  'printer_offline',
  'printer_online',
  'printers_unreachable',
  'printers_reachable',
  'printer_warning',
  'spool_replaced_question',
  'spool_replaced_refused',
  'visit_declined',
  'run_needs_details',
  'print_start_failed',
  'repeat_not_started',
  'repeats_go_on',
  'one_off_waiting',
  'sent_to_repair',
];

export const CHAT_KINDS: ReadonlyArray<{ kind: NotificationKind; shelf: ChatShelf }> =
  OVERRIDABLE_KINDS.map((kind) => ({
    kind,
    shelf: routeOf(kind, null, { printing: false }).shelf as ChatShelf,
  }));
