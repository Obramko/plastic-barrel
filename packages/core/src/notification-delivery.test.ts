import { describe, expect, it } from 'vitest';
import type { NotificationKind } from './hooks.ts';
import {
  CHAT_CHANNELS,
  CHAT_KINDS,
  type ChatChannel,
  type ChatRouting,
  chatDelivery,
  formatKindOverrides,
  groupRouting,
  isForPerson,
  NOTIFY_CHANNELS,
  notificationDelivery,
  parseKindOverrides,
  personRouting,
  type RoutingValues,
  SHELF_SETTING_KEYS,
  shelfSettingKey,
} from './notification-delivery.ts';
import { groupChatsGet, type Route, routeOf, type Shelf } from './notification-route.ts';

describe('kind overrides', () => {
  it('reads and writes kind:channel=delivery entries', () => {
    const text = 'printer_offline:telegram=silent,print_finished:google-chat=ring';
    expect(parseKindOverrides(text)).toEqual([
      { kind: 'printer_offline', channel: 'telegram', delivery: 'silent' },
      { kind: 'print_finished', channel: 'google-chat', delivery: 'ring' },
    ]);
    expect(formatKindOverrides(parseKindOverrides(text) ?? [])).toBe(text);
    expect(parseKindOverrides('')).toEqual([]);
  });

  it('refuses an unknown channel or delivery, a repeat and anything else', () => {
    for (const text of [
      'printer_offline:carrier-pigeon=silent',
      'printer_offline:telegram=loud',
      'printer_offline:telegram=off,printer_offline:telegram=ring',
      'printer_offline',
      ',',
    ]) {
      expect(parseKindOverrides(text)).toBeNull();
    }
  });
});

describe('personRouting', () => {
  it('takes the person’s value, else the farm’s, else the default', () => {
    const routing = personRouting(
      'telegram',
      { notifyDispatcherTelegram: 'silent', notifyNowGoogleChat: 'off' },
      { notifyVisitTelegram: 'ring' },
    );
    expect(routing.shelves).toEqual({ now: 'ring', visit: 'ring', dispatcher: 'silent' });
  });

  it('adds the kind overrides of both levels, the person’s winning', () => {
    const routing = personRouting(
      'telegram',
      { notifyKinds: 'printer_offline:telegram=silent,needs_check:telegram=off' },
      { notifyKinds: 'needs_check:telegram=ring,print_failed:google-chat=off' },
    );
    expect(routing.kinds).toEqual({ printer_offline: 'silent', needs_check: 'ring' });
  });

  it('names one setting per shelf and channel', () => {
    expect(shelfSettingKey('dispatcher', 'google-chat')).toBe('notifyDispatcherGoogleChat');
    expect(shelfSettingKey('now', 'push')).toBe('notifyNowPush');
    expect(SHELF_SETTING_KEYS).toHaveLength(9);
  });
});

describe('push as a channel of a person (Web Push spec 5)', () => {
  it('has shelves and single kinds of its own', () => {
    const routing = personRouting(
      'push',
      { notifyNowTelegram: 'off', notifyDispatcherPush: 'silent' },
      { notifyKinds: 'print_failed:push=off,needs_check:telegram=off' },
    );
    expect(routing.shelves).toEqual({ now: 'ring', visit: 'off', dispatcher: 'silent' });
    expect(routing.kinds).toEqual({ print_failed: 'off' });
  });

  it('is no messenger: group chats and reports do not know it', () => {
    expect(CHAT_CHANNELS).not.toContain('push');
    expect(NOTIFY_CHANNELS).toEqual(['telegram', 'google-chat', 'push']);
  });
});

describe('isForPerson', () => {
  const all = { recipientIds: null, toPrivateChats: true, privateChatIds: null };

  it('goes to everyone unless it names people, a shift or no private channel at all', () => {
    expect(isForPerson(all, 'whiskers')).toBe(true);
    expect(isForPerson({ ...all, recipientIds: ['tabby'] }, 'whiskers')).toBe(false);
    expect(isForPerson({ ...all, privateChatIds: ['tabby'] }, 'whiskers')).toBe(false);
    expect(
      isForPerson({ ...all, recipientIds: ['whiskers'], privateChatIds: [] }, 'whiskers'),
    ).toBe(false);
    expect(isForPerson({ ...all, toPrivateChats: false }, 'whiskers')).toBe(false);
  });
});

describe('notificationDelivery', () => {
  const routing = personRouting('push', {}, {});

  it('follows the shelf, keeps a quiet route quiet and leaves the log in the app', () => {
    const get = (kind: NotificationKind, shelf: Shelf, reason: string | null = null) =>
      notificationDelivery(routing, { kind, shelf, reason });
    expect(get('print_paused', 'now', 'runout')).toBe('ring');
    expect(get('print_finished', 'visit')).toBe('off');
    expect(get('printer_offline', 'dispatcher')).toBe('silent');
    expect(get('print_start_failed', 'dispatcher')).toBe('ring');
    expect(get('ai_key_rejected', 'log')).toBe('off');
  });

  it('sends one whose raiser picked the people whatever the shelf says', () => {
    const off = personRouting('push', { notifyNowPush: 'off' }, {});
    expect(
      notificationDelivery(off, { kind: 'clearing_hold_set', shelf: 'now', reason: null }),
    ).toBe('ring');
  });

  it('keeps “Change the spool now” to the shelf although its people are picked', () => {
    const said = { kind: 'spool_change_now', shelf: 'now', reason: null };
    expect(notificationDelivery(routing, said)).toBe('ring');
    const off = personRouting('push', { notifyNowPush: 'off' }, {});
    expect(notificationDelivery(off, said)).toBe('off');
  });
});

describe('chatDelivery', () => {
  const routing: ChatRouting = {
    shelves: { now: 'ring', visit: 'off', dispatcher: 'ring' },
    kinds: { printer_offline: 'ring' },
  };

  it('keeps a silent route silent on a shelf with sound, and a kind with sound rings', () => {
    expect(chatDelivery(routing, { kind: 'visit_declined', shelf: 'dispatcher' }, false)).toBe(
      'silent',
    );
    expect(chatDelivery(routing, { kind: 'printer_offline', shelf: 'dispatcher' }, false)).toBe(
      'ring',
    );
    expect(chatDelivery(routing, { kind: 'print_finished', shelf: 'visit' }, true)).toBe('off');
  });

  it('sends one from a server before routes as it comes', () => {
    expect(chatDelivery(routing, { kind: 'print_failed', shelf: null }, true)).toBe('ring');
  });

  it('lists the kinds a person may set apart, each on its shelf', () => {
    expect(CHAT_KINDS).toContainEqual({ kind: 'print_finished', shelf: 'visit' });
    expect(CHAT_KINDS).toContainEqual({ kind: 'printer_offline', shelf: 'dispatcher' });
    expect(CHAT_KINDS.every(({ shelf }) => shelf !== ('log' as string))).toBe(true);
  });
});

/**
 * Review focus 1 of the release plan: nobody's messages change the day the routing table ships.
 *
 * The farm: Whiskers works at the Cat house, takes Telegram in a direct chat and asked for "print
 * finished" in chat; Tabby, the owner, starts prints, takes Google Chat in a direct chat and has
 * quiet hours; the "Night shift" Telegram group follows the farm. For every kind, reason and
 * printing state, each chat gets a notification before the migration exactly when it gets it
 * after, with the same sound. Quiet hours act after this choice, in code the routing leaves alone.
 */
describe('review focus 1: nobody’s messages change', () => {
  interface Chat {
    name: string;
    group: boolean;
    channel: ChatChannel;
    onSite: boolean;
    dispatcher: boolean;
    actor: boolean;
    /** The person's `printFinishedInChat` before the migration. */
    printFinishedInChat: boolean;
    /** The person's values after the migration (migration 0141), as stored. */
    migrated: RoutingValues;
  }

  const chats: Chat[] = [
    {
      name: 'Whiskers, Telegram direct',
      group: false,
      channel: 'telegram',
      onSite: true,
      dispatcher: false,
      actor: true,
      printFinishedInChat: true,
      migrated: { notifyVisitTelegram: 'ring', notifyVisitGoogleChat: 'ring' },
    },
    {
      name: 'Whiskers off shift, Telegram direct',
      group: false,
      channel: 'telegram',
      onSite: false,
      dispatcher: false,
      actor: false,
      printFinishedInChat: true,
      migrated: { notifyVisitTelegram: 'ring', notifyVisitGoogleChat: 'ring' },
    },
    {
      name: 'Tabby with quiet hours, Google Chat direct',
      group: false,
      channel: 'google-chat',
      onSite: false,
      dispatcher: true,
      actor: false,
      printFinishedInChat: false,
      migrated: {},
    },
    {
      name: 'Tabby on site, Google Chat direct',
      group: false,
      channel: 'google-chat',
      onSite: true,
      dispatcher: true,
      actor: true,
      printFinishedInChat: false,
      migrated: {},
    },
    {
      name: 'Night shift, Telegram group',
      group: true,
      channel: 'telegram',
      onSite: false,
      dispatcher: false,
      actor: false,
      printFinishedInChat: false,
      migrated: {},
    },
  ];

  /** Kinds with the reasons that change their route. */
  const cases: Array<[string, string | null]> = [
    ['print_finished', null],
    ['print_failed', null],
    ['print_cancelled', null],
    ['print_paused', 'runout'],
    ['filament_change_needed', 'Cat PLA Pink (ears)'],
    ['needs_check', 'emergency_stop'],
    ['needs_check', 'restart'],
    ['printer_offline', null],
    ['printers_unreachable', null],
    ['printer_online', null],
    ['printers_reachable', null],
    ['printer_warning', 'driver_overheating'],
    ['printer_warning', 'left_on'],
    ['printer_warning', 'paused_hot_nozzle'],
    ['printer_warning', 'bed_out_of_level'],
    ['printer_warning', 'light_stuck_on'],
    ['printer_warning', 'spoolman_mismatch'],
    ['printer_warning', null],
    ['spool_replaced_question', null],
    ['spool_replaced_refused', 'no_unused_spool'],
    ['visit_declined', null],
    ['run_needs_details', null],
    ['print_start_failed', 'refused'],
    ['repeat_not_started', 'needs_check'],
    ['one_off_waiting', null],
    ['upload_waiting', null],
    ['plate_version_added', null],
    ['distribution_failed', null],
    ['catalog_rate_limited', 'token'],
    ['print_block_set', null],
    ['manual_left', null],
  ];

  type Outcome = 'nothing' | 'ring' | 'silent';

  /** Whom the route addresses among the people; unchanged code, the same before and after. */
  function addressed(route: Route, chat: Chat): boolean {
    return (
      (route.onSite && chat.onSite) ||
      (route.dispatchers && chat.dispatcher) ||
      (route.actor && chat.actor)
    );
  }

  /** The routing as it was before this change, frozen here. */
  function before(route: Route, chat: Chat): Outcome {
    if (route.ownAudience) return 'ring';
    if (route.shelf === 'log') return 'nothing';
    const toGroupChats = route.shelf === 'now';
    if (chat.group) return toGroupChats ? 'ring' : 'nothing';
    // The people on site got "print finished" only when they asked for it.
    const people =
      (route.onSite && chat.onSite && (route.shelf !== 'visit' || chat.printFinishedInChat)) ||
      (route.dispatchers && chat.dispatcher) ||
      (route.actor && chat.actor);
    if (!people) return 'nothing';
    return route.shelf === 'dispatcher' && !route.ring ? 'silent' : 'ring';
  }

  /** The routing now: the farm's defaults, the migrated values and the chat's table. */
  function after(route: Route, kind: string, chat: Chat): Outcome {
    if (route.ownAudience) return 'ring';
    if (route.shelf === 'log') return 'nothing';
    if (chat.group) {
      if (!groupChatsGet(route.shelf)) return 'nothing';
    } else if (!addressed(route, chat)) {
      return 'nothing';
    }
    const routing = chat.group ? groupRouting({}) : personRouting(chat.channel, {}, chat.migrated);
    const rings = !(route.shelf === 'dispatcher' && !route.ring);
    const delivery = chatDelivery(routing, { kind, shelf: route.shelf }, rings);
    return delivery === 'off' ? 'nothing' : delivery;
  }

  for (const [kind, reason] of cases) {
    for (const printing of [false, true]) {
      it(`${kind}${reason === null ? '' : ` (${reason})`}${printing ? ' while printing' : ''}`, () => {
        const route = routeOf(kind, reason, { printing });
        const table = chats.map((chat) => [chat.name, before(route, chat)]);
        expect(chats.map((chat) => [chat.name, after(route, kind, chat)])).toEqual(table);
      });
    }
  }
});
