import {
  FakeClock,
  type FarmAction,
  type OnMyWay,
  type PrinterView,
  type VisitPlan,
  type VisitPrinter,
} from '@plastic-barrel/core';
import type { ChannelMessage, ChannelPress } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { VisitCalls, type VisitCallsDeps } from './visit-calls.ts';

const at = (hhmm: string) => new Date(`2026-11-17T${hhmm}:00Z`);
const MIN = 60_000;
const FARM = 'farm';

function ready(name: string, hhmm: string): VisitPrinter {
  return { printer: { id: name, name } as PrinterView, readyAt: at(hhmm), action: 'clear' };
}

const FOUR = [
  ready('Mittens', '10:34'),
  ready('Socks', '10:38'),
  ready('Tiger', '10:40'),
  ready('Luna', '10:50'),
];

interface World {
  clock: FakeClock;
  printers: VisitPrinter[];
  /** Printers cleared since: they no longer wait. */
  cleared: Set<string>;
  onSite: string[];
  quiet: Set<string>;
  actions: FarmAction[];
  way: OnMyWay | null;
  lastVisitAt: Date | null;
  cancelled: OnMyWay[];
  declinedAll: number;
  history: { messages: ChannelMessage[]; presses: ChannelPress[] };
}

function world(overrides: Partial<World> = {}): World {
  return {
    clock: new FakeClock(at('10:30')),
    printers: FOUR,
    cleared: new Set(),
    onSite: ['u-ann', 'u-bob'],
    quiet: new Set(),
    actions: [action('u-ann', '09:30')],
    way: null,
    lastVisitAt: at('09:30'),
    cancelled: [],
    declinedAll: 0,
    history: { messages: [], presses: [] },
    ...overrides,
  };
}

function action(userId: string, hhmm: string): FarmAction {
  return {
    id: `${userId}-${hhmm}`,
    kind: 'plate_cleared',
    printerId: 'Ginger',
    printerName: 'Ginger',
    locationId: FARM,
    runId: null,
    userId,
    via: 'bot',
    at: at(hhmm),
  };
}

function calls(w: World): VisitCalls {
  const deps: VisitCallsDeps = {
    clock: w.clock,
    locations: () => [FARM],
    plan: async () => {
      const now = w.clock.now();
      const left = w.printers.filter((p) => !w.cleared.has(p.printer.id));
      const plan: VisitPlan = {
        next:
          left.length === 0
            ? null
            : { canGoAt: left[0]?.readyAt ?? now, shouldGoAt: at('10:50'), printers: left },
        after: null,
        idleWithinAllowance: [],
        blocked: [],
      };
      return {
        plan,
        values: { gatherS: 300, intervalS: 3600, idleAllowance: 0, turnS: 600, nearS: 900 },
      };
    },
    waiting: async () =>
      w.printers
        .filter((p) => !w.cleared.has(p.printer.id) && p.readyAt <= w.clock.now())
        .map((p) => p.printer.id),
    lastVisitAt: () => w.lastVisitAt,
    onMyWay: () => w.way,
    onSite: async () => w.onSite,
    actionsToday: async () => w.actions,
    quiet: async (userId) => w.quiet.has(userId),
    history: async () => w.history,
    cancelPostponed: async (way) => {
      w.cancelled.push(way);
      w.way = null;
    },
    declinedByAll: async () => {
      w.declinedAll += 1;
    },
    onError: (error) => {
      throw error;
    },
  };
  return new VisitCalls(deps);
}

const going = (userId: string, hhmm: string, kind: 'going' | 'postponed' = 'going'): OnMyWay => ({
  id: `way-${userId}`,
  locationId: FARM,
  userId,
  username: userId.slice(2),
  since: at(hhmm),
  until: new Date(at(hhmm).getTime() + 30 * MIN),
  via: 'bot',
  kind,
  callAt: kind === 'postponed' ? at('10:50') : null,
});

async function advanceTo(w: World, c: VisitCalls, hhmm: string) {
  w.clock.set(at(hhmm));
  await c.refresh();
}

describe('VisitCalls (notifications design 5.2 to 5.5)', () => {
  it('the call at 10:40 rings Ann only', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:39');
    expect(c.current(FARM)).toBeNull();
    await advanceTo(w, c, '10:40');
    const call = c.current(FARM);
    expect(call).toMatchObject({
      calledAt: at('10:40'),
      printerIds: ['Mittens', 'Socks', 'Tiger'],
      waves: [{ at: at('10:40'), userIds: ['u-ann'] }],
    });
    expect(c.rings(call, 'u-ann')).toBe(true);
    expect(c.rings(call, 'u-bob')).toBe(false);
  });

  it('with no answer Bob is called at 10:50', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    await advanceTo(w, c, '10:49');
    expect(c.current(FARM)?.waves).toHaveLength(1);
    await advanceTo(w, c, '10:50');
    expect(c.current(FARM)?.waves[1]).toEqual({ at: at('10:50'), userIds: ['u-bob'] });
  });

  it('Ann’s answer ends the turn', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    w.way = going('u-ann', '10:41');
    await advanceTo(w, c, '10:55');
    expect(c.current(FARM)?.waves).toHaveLength(1);
  });

  it('Ann’s Not going at 11:02 calls Bob at once, and Ann is not called again', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    w.clock.set(at('10:42'));
    expect(await c.decline(FARM, 'u-ann')).toBe(true);
    const call = c.current(FARM);
    expect(call?.waves[1]).toEqual({ at: at('10:42'), userIds: ['u-bob'] });
    expect(call?.declined).toEqual(['u-ann']);
    expect(c.rings(call, 'u-ann')).toBe(false);
  });

  it('when Ann and Bob both decline nobody is going and the dispatcher is told once', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    await c.decline(FARM, 'u-ann');
    await c.decline(FARM, 'u-bob');
    expect(c.current(FARM)?.nobodyGoing).toBe(true);
    expect(w.declinedAll).toBe(1);
    await advanceTo(w, c, '11:10');
    expect(c.current(FARM)?.waves).toHaveLength(2);
    expect(w.declinedAll).toBe(1);
  });

  it('with no visit today everyone on site is called at once', async () => {
    const w = world({ actions: [] });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    expect(c.current(FARM)?.waves).toEqual([{ at: at('10:40'), userIds: ['u-ann', 'u-bob'] }]);
  });

  it('a person in quiet hours is passed over at once', async () => {
    const w = world({ quiet: new Set(['u-ann']) });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    const call = c.current(FARM);
    expect(call?.waves).toEqual([
      { at: at('10:40'), userIds: ['u-ann'] },
      { at: at('10:40'), userIds: ['u-bob'] },
    ]);
    expect(c.rings(call, 'u-ann')).toBe(false);
    expect(c.rings(call, 'u-bob')).toBe(true);
  });

  it('a printer ready after the call joins it', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    await advanceTo(w, c, '10:50');
    expect(c.current(FARM)?.printerIds).toEqual(['Mittens', 'Socks', 'Tiger', 'Luna']);
  });

  it('the visit is done when every printer of it was cleared or checked', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    for (const name of ['Mittens', 'Socks', 'Tiger']) w.cleared.add(name);
    w.lastVisitAt = at('10:48');
    await advanceTo(w, c, '10:48');
    expect(c.current(FARM)).toMatchObject({ doneAt: at('10:48'), cleared: 3 });
    // Luna, ready at 10:50, is the next visit's: a call of its own.
    await advanceTo(w, c, '10:55');
    expect(c.current(FARM)).toMatchObject({ calledAt: at('10:55'), printerIds: ['Luna'] });
  });

  it('a postponed answer calls nobody until the next visit’s time, then calls that person', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    w.way = going('u-ann', '10:41', 'postponed');
    await advanceTo(w, c, '10:49');
    expect(c.current(FARM)?.waves).toHaveLength(1);
    await advanceTo(w, c, '10:50');
    const call = c.current(FARM);
    expect(w.cancelled).toHaveLength(1);
    expect(call).toMatchObject({
      calledAt: at('10:50'),
      printerIds: ['Mittens', 'Socks', 'Tiger', 'Luna'],
      waves: [{ at: at('10:50'), userIds: ['u-ann'] }],
    });
    expect(c.rings(call, 'u-ann')).toBe(true);
  });

  it('the turn after a restart at minute four calls Bob at minute ten', async () => {
    const message = (userId: string, rang: boolean): ChannelMessage => ({
      id: `m-${userId}`,
      channel: 'telegram',
      address: userId,
      chatKind: 'private',
      userId,
      shelf: 'visit',
      state: 'time_to_go',
      locationId: FARM,
      printerIds: ['Mittens', 'Socks', 'Tiger'],
      notificationIds: [],
      rang,
      ref: '1',
      sentAt: at('10:40'),
      editedAt: null,
      removedAt: null,
    });
    const w = world({
      history: { messages: [message('u-ann', true), message('u-bob', false)], presses: [] },
    });
    w.clock.set(at('10:44'));
    const c = calls(w);
    await c.restore();
    await c.refresh();
    expect(c.current(FARM)).toMatchObject({
      calledAt: at('10:40'),
      waves: [{ at: at('10:40'), userIds: ['u-ann'] }],
    });
    await advanceTo(w, c, '10:50');
    expect(c.current(FARM)?.waves[1]?.userIds).toEqual(['u-bob']);
  });

  it('declines survive a restart', async () => {
    const w = world({
      history: {
        messages: [
          {
            id: 'm-ann',
            channel: 'telegram',
            address: '1',
            chatKind: 'private',
            userId: 'u-ann',
            shelf: 'visit',
            state: 'time_to_go',
            locationId: FARM,
            printerIds: ['Mittens'],
            notificationIds: [],
            rang: true,
            ref: '1',
            sentAt: at('10:40'),
            editedAt: null,
            removedAt: null,
          },
        ],
        presses: [
          {
            id: 'p1',
            channel: 'telegram',
            address: '1',
            userId: 'u-ann',
            messageId: 'm-ann',
            action: 'decline',
            at: at('10:41'),
          },
        ],
      },
    });
    w.clock.set(at('10:42'));
    const c = calls(w);
    await c.restore();
    await c.refresh();
    expect(c.current(FARM)?.declined).toEqual(['u-ann']);
    expect(c.current(FARM)?.waves[1]?.userIds).toEqual(['u-bob']);
  });
});
