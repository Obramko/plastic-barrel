import {
  FakeClock,
  FakeScheduler,
  type FarmNotification,
  type OnMyWay,
  type QuietModes,
  quietModesOf,
  type Settings,
} from '@plastic-barrel/core';
import type { ChannelMessage, NewChannelMessage, PushDevice } from '@plastic-barrel/db';
import { beforeEach, describe, expect, it } from 'vitest';
import type { VisitCall } from '../visit-calls.ts';
import { PushNotifier } from './push-notifier.ts';
import type { PushOptions, PushResult } from './send.ts';
import type { CloseMessage, ShowMessage } from './text.ts';

const NOW = new Date('2026-12-22T09:00:00Z');
const FCM = 'https://fcm.googleapis.com/fcm/send/';
const APPLE = 'https://web.push.apple.com/';
const HOME = '00000000-0000-4000-8000-0000000000f1';

let next = 0;

function notification(overrides: Partial<FarmNotification> = {}): FarmNotification {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    kind: 'print_paused',
    printerId: 'mittens',
    printerName: 'Mittens',
    reason: 'runout',
    hold: null,
    bed: null,
    blockId: null,
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    privateChatIds: null,
    shelf: 'now',
    held: false,
    deliverAt: null,
    createdAt: NOW,
    closedAt: null,
    closedReason: null,
    ...overrides,
  };
}

interface Sent {
  to: string;
  message: ShowMessage | CloseMessage;
  options: PushOptions;
}

/** A farm of people with devices, whose push service writes down what it was sent. */
class Farm {
  readonly clock = new FakeClock(NOW);
  readonly schedule = new FakeScheduler(this.clock);
  devices: PushDevice[] = [];
  readonly people = new Map<string, string[]>();
  farmSettings: Partial<Settings> = {};
  readonly own = new Map<string, Partial<Settings>>();
  readonly quietPeople = new Map<string, { modes: QuietModes; dangerRings: boolean }>();
  readonly sent: Sent[] = [];
  /** What the service answers for an address, in turn; it takes every message by default. */
  readonly answers = new Map<string, PushResult[]>();
  recorded: ChannelMessage[] = [];
  way: OnMyWay | null = null;
  readonly errors: unknown[] = [];

  person(id: string, permissions: string[], ...devices: string[]): void {
    this.people.set(id, permissions);
    for (const endpoint of devices) {
      this.devices.push({
        id: `${id}-${this.devices.length}`,
        userId: id,
        sessionId: `${id}-session-${this.devices.length}`,
        endpoint,
        p256dh: 'key',
        auth: 'auth',
        name: 'Chrome on Android',
        createdAt: NOW,
        lastSentAt: null,
      });
    }
  }

  notifier(): PushNotifier {
    return new PushNotifier({
      clock: this.clock,
      schedule: this.schedule,
      devices: {
        all: async () => [...this.devices],
        ofUser: async (id: string) => this.devices.filter((device) => device.userId === id),
        markSent: async () => {},
        remove: async (id: string) => {
          this.devices = this.devices.filter((device) => device.id !== id);
          return true;
        },
      } as never,
      record: {
        add: async (message: NewChannelMessage) => {
          const added = {
            ...message,
            proposalId: null,
            id: String(this.recorded.length),
            editedAt: null,
            removedAt: null,
          };
          this.recorded.push(added);
          return added;
        },
        about: async (_channel: string, id: string) =>
          this.recorded.filter((m) => m.notificationIds.includes(id) && m.removedAt === null),
        editable: async (_channel: string, since: Date) =>
          this.recorded.filter((m) => m.sentAt >= since && m.removedAt === null),
        sentSince: async (_channel: string, since: Date) =>
          this.recorded.filter((m) => m.sentAt >= since),
        markRemoved: async (_channel: string, address: string, refs: string[], at: Date) => {
          for (const m of this.recorded) {
            if (m.address === address && refs.includes(m.ref)) m.removedAt ??= at;
          }
        },
      } as never,
      accounts: {
        getUser: async (id: string) =>
          this.people.has(id) ? ({ id, permissions: this.people.get(id) } as never) : null,
      },
      settings: {
        farm: async () => this.farmSettings,
        mine: async (id: string) => this.own.get(id) ?? {},
        effective: async (id: string) =>
          ({ language: 'en', ...this.farmSettings, ...this.own.get(id) }) as Settings,
      } as never,
      quiet: {
        ahead: async (ids: readonly string[]) =>
          new Map(
            ids.map((id) => {
              const quiet = this.quietPeople.get(id);
              const stretch = { from: NOW, to: new Date(NOW.getTime() + 8 * 3_600_000) };
              return [
                id,
                {
                  quiet: {
                    stretches: quiet === undefined ? [] : [stretch],
                    modes: quiet?.modes ?? quietModesOf({}),
                    dangerRings: quiet?.dangerRings ?? true,
                  },
                },
              ];
            }),
          ) as never,
      },
      farm: {
        view: (id: string) => ({ name: id[0]?.toUpperCase() + id.slice(1) }) as never,
        locations: () => [{ id: HOME, name: 'Cat house' }] as never,
        onMyWay: () => this.way,
      },
      keys: { pair: async () => ({ publicKey: 'public', privateKey: 'private' }) } as never,
      send: async (_keys, device, payload, options) => {
        this.sent.push({ to: device.endpoint, message: JSON.parse(payload), options });
        return this.answers.get(device.endpoint)?.shift() ?? 'sent';
      },
      onError: (error) => void this.errors.push(error),
    });
  }

  shown(): string[] {
    return this.sent.flatMap(({ to, message }) => (message.type === 'show' ? [to] : []));
  }

  closed(): Sent[] {
    return this.sent.filter(({ message }) => message.type === 'close');
  }
}

let farm: Farm;
let push: PushNotifier;
const PHONE = `${FCM}whiskers-phone`;
const LAPTOP = `${FCM}whiskers-laptop`;
const SOCKS = `${FCM}socks`;

beforeEach(() => {
  farm = new Farm();
  farm.person('whiskers', ['notifications.view', 'printers.view'], PHONE, LAPTOP);
  farm.person('socks', ['notifications.view', 'printers.view'], SOCKS);
  push = farm.notifier();
});

describe('who gets a push', () => {
  it('every device of the people it is for, with the page a tap opens', async () => {
    const paused = notification({ privateChatIds: ['whiskers'] });
    await push.tell(paused);
    expect(farm.shown()).toEqual([PHONE, LAPTOP]);
    expect(farm.sent[0]?.message).toMatchObject({
      tag: paused.id,
      title: 'Mittens',
      path: '/printers/mittens',
      silent: false,
      lang: 'en',
    });
    expect(farm.sent[0]?.options).toMatchObject({ urgency: 'high' });
    expect(farm.sent[0]?.options.topic).toMatch(/^[0-9a-f]{32}$/);
    expect(farm.recorded).toMatchObject([
      { channel: 'push', userId: 'whiskers', shelf: 'now', rang: true, ref: paused.id },
      { channel: 'push', userId: 'whiskers' },
    ]);
  });

  it('nobody without the permission, and nothing of the log shelf', async () => {
    farm.people.set('whiskers', []);
    await push.tell(notification({ recipientIds: ['whiskers'] }));
    await push.tell(notification({ kind: 'ai_key_rejected', shelf: 'log' }));
    await push.tell(notification({ toPrivateChats: false }));
    expect(farm.sent).toEqual([]);
  });

  it('a clearing hold reaches whoever clears plates, whatever they chose for push', async () => {
    farm.people.set('whiskers', ['printers.operate']);
    farm.farmSettings = { notifyNowPush: 'off' };
    const hold = { kind: 'clearing_hold_set' as const, printerId: null, printerName: '' };
    await push.tell(notification({ ...hold, reason: null, recipientIds: ['whiskers'] }));
    expect(farm.shown()).toEqual([PHONE, LAPTOP]);
    expect(farm.sent[0]?.message).toMatchObject({ path: '/notifications' });
  });

  it('follows the choices for push: the farm’s, the person’s, and a single kind', async () => {
    farm.farmSettings = { notifyNowPush: 'silent' };
    farm.own.set('socks', { notifyKinds: 'print_paused:push=off' });
    await push.tell(notification());
    expect(farm.shown()).toEqual([PHONE, LAPTOP]);
    expect(farm.sent[0]?.message).toMatchObject({ silent: true });
    // "Print finished" is off by default, as in chats.
    await push.tell(notification({ kind: 'print_finished', reason: null, shelf: 'visit' }));
    expect(farm.sent).toHaveLength(2);
  });
});

describe('quiet hours', () => {
  const only = { recipientIds: ['socks'] };

  it('silence a push, let danger ring, and leave what waits for the report in the app', async () => {
    const modes: QuietModes = { ...quietModesOf({}), now: 'silent', dispatcher: 'report' };
    farm.quietPeople.set('socks', { modes, dangerRings: true });
    await push.tell(notification(only));
    await push.tell(notification({ ...only, kind: 'printer_warning', reason: 'mcu_overheating' }));
    await push.tell(
      notification({ ...only, kind: 'print_start_failed', shelf: 'dispatcher', reason: null }),
    );
    expect(farm.sent.map(({ message }) => message.type === 'show' && message.silent)).toEqual([
      true,
      false,
    ]);
  });
});

describe('one sound for one trouble', () => {
  it('several printers with the same trouble within a minute ring once', async () => {
    const to = { recipientIds: ['socks'] };
    await push.tell(notification(to));
    await push.tell(notification({ ...to, printerId: 'luna', printerName: 'Luna' }));
    farm.clock.advance(61_000);
    await push.tell(notification({ ...to, printerId: 'tiger', printerName: 'Tiger' }));
    expect(farm.sent.map(({ message }) => message.type === 'show' && message.silent)).toEqual([
      false,
      true,
      false,
    ]);
  });
});

describe('closing', () => {
  it('takes the notification off each device that shows it, once', async () => {
    const paused = notification();
    await push.tell(paused);
    farm.sent.length = 0;
    const closed = { ...paused, closedAt: NOW, closedReason: 'resumed' as const };
    await push.close(closed);
    await push.close(closed);
    expect(farm.sent.map(({ to }) => to).sort()).toEqual([LAPTOP, PHONE, SOCKS].sort());
    expect(farm.sent[0]?.message).toMatchObject({ type: 'close', tags: [paused.id] });
    // The service drops the notification itself for a phone that has yet to get it.
    expect(farm.sent[0]?.options.topic).toBe(paused.id.replaceAll('-', ''));
  });

  it('never passes the sending of the same notification', async () => {
    const paused = notification({ recipientIds: ['socks'] });
    const telling = push.tell(paused);
    await push.close({ ...paused, closedAt: NOW, closedReason: 'resumed' });
    await telling;
    expect(farm.sent.map(({ message }) => message.type)).toEqual(['show', 'close']);
  });

  it('sends none to a device of Apple, whose app would lose its subscription', async () => {
    farm.person('luna', ['notifications.view'], `${APPLE}luna`);
    const paused = notification({ recipientIds: ['luna'] });
    await push.tell(paused);
    await push.close({ ...paused, closedAt: NOW, closedReason: 'resumed' });
    expect(farm.closed()).toEqual([]);
    expect(farm.recorded[0]?.removedAt).toEqual(NOW);
  });

  it('works after a restart, from the record', async () => {
    const paused = notification({ recipientIds: ['socks'] });
    await push.tell(paused);
    await farm.notifier().close({ ...paused, closedAt: NOW, closedReason: 'resumed' });
    expect(farm.closed()).toHaveLength(1);
  });

  it('leaves the other devices of a person who read it', async () => {
    const paused = notification();
    await push.tell(paused);
    const phone = farm.devices[0];
    await push.read('whiskers', [paused.id], phone?.sessionId ?? null);
    expect(farm.closed().map(({ to }) => to)).toEqual([LAPTOP]);
    // Socks has not read it.
    expect(farm.recorded.filter((m) => m.removedAt === null).map((m) => m.userId)).toEqual([
      'socks',
    ]);
  });
});

describe('waiting for `deliverAt`', () => {
  const due = new Date(NOW.getTime() + 10 * 60_000);

  it('goes out then, unless it closed', async () => {
    const offline = notification({ recipientIds: ['socks'], deliverAt: due });
    const gone = notification({ recipientIds: ['socks'], deliverAt: due });
    await push.tell(offline);
    await push.tell(gone);
    await push.close({ ...gone, closedAt: NOW, closedReason: 'online' });
    expect(farm.sent).toEqual([]);
    await farm.schedule.advance(10 * 60_000);
    await push.idle();
    expect(farm.sent.map(({ message }) => 'tag' in message && message.tag)).toEqual([offline.id]);
  });

  it('is picked up after a restart, and not sent twice', async () => {
    const waits = notification({ recipientIds: ['socks'], deliverAt: due });
    const missed = notification({
      recipientIds: ['socks'],
      deliverAt: new Date(NOW.getTime() - 60_000),
    });
    const old = notification({
      recipientIds: ['socks'],
      deliverAt: new Date(NOW.getTime() - 3_600_000),
    });
    await push.start([waits, missed, old]);
    await push.idle();
    expect(farm.sent).toHaveLength(1);
    await farm.notifier().start([missed]);
    expect(farm.sent).toHaveLength(1);
    await farm.schedule.advance(10 * 60_000);
    await push.idle();
    expect(farm.sent).toHaveLength(2);
  });
});

describe('a repeat', () => {
  it('sounds again on the same notification, for the people on site now', async () => {
    const paused = notification({ privateChatIds: ['whiskers'] });
    await push.tell(paused);
    farm.sent.length = 0;
    await push.repeat({ notification: paused, privateChatIds: ['socks'] });
    expect(farm.shown()).toEqual([SOCKS]);
    expect(farm.sent[0]?.message).toMatchObject({ tag: paused.id, renotify: true, silent: false });
  });
});

describe('the push service', () => {
  it('ends a device whose subscription ended', async () => {
    farm.answers.set(PHONE, ['gone']);
    await push.tell(notification());
    expect(farm.devices.map((device) => device.endpoint)).toEqual([LAPTOP, SOCKS]);
    expect(farm.recorded).toHaveLength(2);
  });

  it('is tried once more when it failed, and one device’s trouble holds up no other', async () => {
    farm.answers.set(PHONE, ['failed', 'sent']);
    farm.answers.set(SOCKS, ['refused']);
    const telling = push.tell(notification());
    await farm.schedule.advance(0);
    expect(farm.shown().sort()).toEqual([LAPTOP, PHONE, SOCKS].sort());
    await farm.schedule.advance(10_000);
    await telling;
    expect(farm.shown().filter((to) => to === PHONE)).toHaveLength(2);
    expect(farm.recorded.map((message) => message.userId)).toEqual(['whiskers', 'whiskers']);
    expect(farm.devices).toHaveLength(3);
    expect(farm.errors).toHaveLength(1);
  });

  it('is not tried again on a device that went meanwhile, as when its person was blocked', async () => {
    farm.answers.set(PHONE, ['failed']);
    const telling = push.tell(notification());
    await farm.schedule.advance(0);
    expect(farm.shown()).toContain(PHONE);
    farm.devices = farm.devices.filter((device) => device.userId !== 'whiskers');
    await farm.schedule.advance(10_000);
    await telling;
    expect(farm.shown().filter((to) => to === PHONE)).toHaveLength(1);
    expect(farm.errors).toEqual([]);
  });

  it('does not hold the server’s stop up', async () => {
    farm.answers.set(SOCKS, ['failed']);
    const telling = push.tell(notification({ recipientIds: ['socks'] }));
    await farm.schedule.advance(0);
    await push.stop();
    await telling;
    expect(farm.sent).toHaveLength(1);
  });

  it('greets a device just turned on and says how it went', async () => {
    farm.own.set('socks', { language: 'uk' });
    const [device] = farm.devices.filter(({ userId }) => userId === 'socks');
    if (device === undefined) throw new Error('no device');
    expect(await push.greet(device)).toBe('sent');
    expect(farm.sent[0]?.message).toMatchObject({ type: 'show', lang: 'uk' });
    expect(farm.recorded).toEqual([]);
  });
});

describe('the call of a visit', () => {
  function call(overrides: Partial<VisitCall> = {}): VisitCall {
    return {
      id: `${HOME}@now`,
      locationId: HOME,
      calledAt: NOW,
      printerIds: ['mittens', 'luna'],
      waves: [{ at: NOW, userIds: ['whiskers'] }],
      declined: [],
      nobodyGoing: false,
      doneAt: null,
      outcome: { cleared: 0, spoolsReplaced: 0, checked: 0, resumed: 0 },
      heard: { userIds: [], groups: [] },
      ...overrides,
    };
  }
  /** The calls as `VisitCalls` answers: a person rings once called, until they decline. */
  const source = (current: VisitCall | null, heard: string[] = []) => ({
    current: () => current,
    rings: (asked: VisitCall | null, userId: string) =>
      asked !== null &&
      !asked.declined.includes(userId) &&
      asked.waves.some((wave) => wave.userIds.includes(userId)),
    heard: (_asked: VisitCall | null, userId: string) => heard.includes(userId),
  });

  it('is told once to each person it rings, also after a restart', async () => {
    await push.followCalls(source(call()));
    await push.followCalls(source(call()));
    await farm.notifier().followCalls(source(call()));
    expect(farm.shown()).toEqual([PHONE, LAPTOP]);
    expect(farm.sent[0]?.message).toMatchObject({
      title: 'Time to go',
      body: 'Mittens, Luna',
      path: '/',
    });
    expect(farm.recorded[0]).toMatchObject({
      shelf: 'visit',
      state: 'time_to_go',
      locationId: HOME,
      printerIds: ['mittens', 'luna'],
      rang: true,
    });
    const wider = call({
      waves: [
        { at: NOW, userIds: ['whiskers'] },
        { at: NOW, userIds: ['socks'] },
      ],
    });
    await push.followCalls(source(wider));
    expect(farm.shown()).toEqual([PHONE, LAPTOP, SOCKS]);
  });

  it('comes without a sound to a person the pauses of its printers already rang', async () => {
    await push.followCalls(source(call(), ['whiskers']));
    expect(farm.shown()).toEqual([PHONE, LAPTOP]);
    expect(farm.sent[0]?.message).toMatchObject({ silent: true, renotify: false });
    expect(farm.recorded[0]).toMatchObject({ state: 'time_to_go', rang: false });
  });

  it('goes away once someone is on the way or the visit is done', async () => {
    await push.followCalls(source(call()));
    farm.way = { userId: 'socks' } as OnMyWay;
    await push.followCalls(source(call()));
    expect(farm.closed()).toHaveLength(2);
    await push.followCalls(source(call({ doneAt: NOW })));
    expect(farm.closed()).toHaveLength(2);
  });

  it('goes away for the person who is not going, and stays for the rest', async () => {
    const waves = [{ at: NOW, userIds: ['whiskers', 'socks'] }];
    await push.followCalls(source(call({ waves })));
    await push.followCalls(source(call({ waves, declined: ['socks'] })));
    expect(farm.closed().map(({ to }) => to)).toEqual([SOCKS]);
  });

  it('rings again for the next call, after the person put the first one off', async () => {
    await push.followCalls(source(call()));
    farm.clock.advance(30 * 60_000);
    const later = call({ calledAt: farm.clock.now() });
    farm.sent.length = 0;
    await push.followCalls(source(later));
    expect(farm.shown()).toEqual([PHONE, LAPTOP]);
  });

  it('does not reach a person who may not see printers', async () => {
    farm.people.set('whiskers', ['notifications.view']);
    await push.followCalls(source(call()));
    expect(farm.sent).toEqual([]);
  });
});
