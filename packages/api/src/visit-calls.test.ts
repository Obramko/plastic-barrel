import {
  callSafely,
  createFarmHooks,
  FakeClock,
  type FarmAction,
  type FarmHooks,
  type OnMyWay,
  type OnMyWayChange,
  type PrinterView,
  type VisitPlan,
  type VisitPrinter,
} from '@plastic-barrel/core';
import type { ChannelMessage, ChannelPress } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import {
  type OpenPause,
  refreshOnMyWayChanges,
  VisitCalls,
  type VisitCallsDeps,
} from './visit-calls.ts';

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
  /** Printers whose print runs now. */
  printing: Set<string>;
  way: OnMyWay | null;
  lastVisitAt: Date | null;
  cancelled: OnMyWay[];
  declinedAll: number;
  /** The locations whose call had nothing left, in order. */
  visitsDone: string[];
  history: { messages: ChannelMessage[]; presses: ChannelPress[] };
  /** The open notifications of paused prints. */
  pauses: OpenPause[];
}

function world(overrides: Partial<World> = {}): World {
  return {
    clock: new FakeClock(at('10:30')),
    printers: FOUR,
    cleared: new Set(),
    onSite: ['u-ann', 'u-bob'],
    quiet: new Set(),
    actions: [action('u-ann', '09:30')],
    printing: new Set(),
    way: null,
    lastVisitAt: at('09:30'),
    cancelled: [],
    declinedAll: 0,
    visitsDone: [],
    history: { messages: [], presses: [] },
    pauses: [],
    ...overrides,
  };
}

function action(
  userId: string,
  hhmm: string,
  kind: FarmAction['kind'] = 'plate_cleared',
  printer = 'Ginger',
): FarmAction {
  return {
    id: `${userId}-${hhmm}-${printer}`,
    kind,
    printerId: printer,
    printerName: printer,
    locationId: FARM,
    runId: null,
    userId,
    via: 'bot',
    at: at(hhmm),
  };
}

function calls(w: World, overrides: Partial<VisitCallsDeps> = {}): VisitCalls {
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
    actionsSince: async (_locationId, from) => w.actions.filter((entry) => entry.at >= from),
    printing: (printerId) => w.printing.has(printerId),
    quiet: async (userId) => w.quiet.has(userId),
    history: async () => w.history,
    openPauses: async () => w.pauses,
    cancelPostponed: async (way) => {
      w.cancelled.push(way);
      w.way = null;
    },
    declinedByAll: async () => {
      w.declinedAll += 1;
    },
    visitDone: async (locationId) => {
      w.visitsDone.push(locationId);
    },
    onError: (error) => {
      throw error;
    },
    ...overrides,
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
    for (const name of ['Mittens', 'Socks', 'Tiger']) {
      w.cleared.add(name);
      w.actions.push(action('u-ann', '10:48', 'plate_cleared', name));
    }
    w.lastVisitAt = at('10:48');
    await advanceTo(w, c, '10:48');
    expect(c.current(FARM)).toMatchObject({
      doneAt: at('10:48'),
      outcome: { cleared: 3, spoolsReplaced: 0, checked: 0, resumed: 0 },
    });
    // Whoever is on the way is not needed any more, once.
    expect(w.visitsDone).toEqual([FARM]);
    await advanceTo(w, c, '10:49');
    expect(w.visitsDone).toEqual([FARM]);
    // Luna, ready at 10:50, is the next visit's: a call of its own.
    await advanceTo(w, c, '10:55');
    expect(c.current(FARM)).toMatchObject({ calledAt: at('10:55'), printerIds: ['Luna'] });
  });

  it('a visit says what it did: a spool replaced and a print resumed are no clears', async () => {
    const w = world({
      printers: [
        ready('Mittens', '10:34'),
        { ...ready('Socks', '10:38'), action: 'look' },
        { ...ready('Tiger', '10:40'), action: 'spool_change' },
      ],
    });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    expect(c.current(FARM)?.printerIds).toEqual(['Mittens', 'Socks', 'Tiger']);
    // Ann clears Mittens and replaces Tiger's spool; Socks's paused print goes on by itself.
    w.actions.push(action('u-ann', '10:44', 'plate_cleared', 'Mittens'));
    w.actions.push(action('u-ann', '10:45', 'spool_replaced', 'Tiger'));
    for (const name of ['Mittens', 'Socks', 'Tiger']) w.cleared.add(name);
    w.printing = new Set(['Socks', 'Tiger']);
    w.lastVisitAt = at('10:44');
    await advanceTo(w, c, '10:46');
    expect(c.current(FARM)?.outcome).toEqual({
      cleared: 1,
      spoolsReplaced: 1,
      checked: 0,
      resumed: 1,
    });
  });

  it('a spool replacement recorded just after the print resumed still counts as one', async () => {
    const w = world({ printers: [{ ...ready('Tiger', '10:34'), action: 'spool_change' }] });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    expect(c.current(FARM)?.printerIds).toEqual(['Tiger']);
    w.cleared.add('Tiger');
    w.printing = new Set(['Tiger']);
    await advanceTo(w, c, '10:46');
    expect(c.current(FARM)?.outcome).toEqual({
      cleared: 0,
      spoolsReplaced: 0,
      checked: 0,
      resumed: 1,
    });
    // The farm finds the spool empty after the resume and records the replacement itself.
    w.actions.push({ ...action('u-ann', '10:46', 'spool_replaced', 'Tiger'), userId: null });
    await advanceTo(w, c, '10:47');
    expect(c.current(FARM)?.outcome).toEqual({
      cleared: 0,
      spoolsReplaced: 1,
      checked: 0,
      resumed: 0,
    });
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
      proposalId: null,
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
            proposalId: null,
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

/** A message a channel sent, for the record; the message of Tiger's pause unless said otherwise. */
function sentMessage(overrides: Partial<ChannelMessage> = {}): ChannelMessage {
  return {
    id: 'm-pause',
    channel: 'telegram',
    address: '4001',
    chatKind: 'private',
    userId: 'u-ann',
    shelf: 'now',
    state: null,
    locationId: null,
    printerIds: ['Tiger'],
    notificationIds: ['n-tiger'],
    proposalId: null,
    rang: true,
    ref: '1',
    sentAt: at('10:39'),
    editedAt: null,
    removedAt: null,
    ...overrides,
  };
}

describe('a call about prints whose pause already rang', () => {
  const tiger = { ...ready('Tiger', '10:34'), action: 'spool_change' as const };
  const pause: OpenPause = { id: 'n-tiger', printerId: 'Tiger', createdAt: at('10:39') };
  const paused = (overrides: Partial<World> = {}) =>
    world({
      printers: [tiger],
      pauses: [pause],
      history: { messages: [sentMessage()], presses: [] },
      ...overrides,
    });

  it('was heard by the person and the group the pause rang for, and by nobody else', async () => {
    const group = sentMessage({ id: 'm-g', chatKind: 'group', address: '-4003', userId: null });
    const w = paused({ history: { messages: [sentMessage(), group], presses: [] } });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    const call = c.current(FARM);
    expect(call?.printerIds).toEqual(['Tiger']);
    expect(c.heard(call, 'u-ann')).toBe(true);
    expect(c.heard(call, 'u-bob')).toBe(false);
    expect(c.heardInGroup(call, 'telegram', '-4003')).toBe(true);
    expect(c.heardInGroup(call, 'telegram', '-4004')).toBe(false);
  });

  it('was not heard when the pause came without a sound', async () => {
    const quiet = sentMessage({ rang: false });
    const w = paused({ history: { messages: [quiet], presses: [] } });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    expect(c.heard(c.current(FARM), 'u-ann')).toBe(false);
  });

  it('was not heard when another printer waits as well', async () => {
    const w = paused({ printers: [tiger, ready('Socks', '10:36')] });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    expect(c.current(FARM)?.printerIds).toEqual(['Tiger', 'Socks']);
    expect(c.heard(c.current(FARM), 'u-ann')).toBe(false);
  });

  it('waits for the pause just raised to reach the chats first', async () => {
    const w = paused({ pauses: [{ ...pause, createdAt: at('10:40') }] });
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    expect(c.current(FARM)).toBeNull();
    w.clock.advance(30_000);
    await c.refresh();
    expect(c.heard(c.current(FARM), 'u-ann')).toBe(true);
  });

  it('rings a person who put the visit off once its time comes', async () => {
    const w = paused();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    w.way = going('u-ann', '10:41', 'postponed');
    await advanceTo(w, c, '10:50');
    const call = c.current(FARM);
    expect(call?.calledAt).toEqual(at('10:50'));
    expect(c.heard(call, 'u-ann')).toBe(false);
  });

  it('is not called again after a restart', async () => {
    const called = sentMessage({
      id: 'm-visit',
      shelf: 'visit',
      state: 'time_to_go',
      locationId: FARM,
      notificationIds: [],
      rang: false,
      sentAt: at('10:40'),
    });
    const w = paused({ history: { messages: [sentMessage(), called], presses: [] } });
    w.clock.set(at('10:42'));
    const c = calls(w);
    await c.restore();
    await c.refresh();
    const call = c.current(FARM);
    expect(call?.waves).toEqual([{ at: at('10:40'), userIds: ['u-ann'] }]);
    expect(c.heard(call, 'u-ann')).toBe(true);
  });
});

describe('who answered the visit a printer is in', () => {
  it('names who declined and who is on the way, for the printers of the call only', async () => {
    const w = world();
    const c = calls(w);
    expect(c.answered(FARM, 'Tiger')).toEqual([]);
    await advanceTo(w, c, '10:40');
    expect(c.answered(FARM, 'Tiger')).toEqual([]);
    await c.decline(FARM, 'u-ann');
    w.way = going('u-bob', '10:41');
    expect(c.answered(FARM, 'Tiger')).toEqual(['u-ann', 'u-bob']);
    expect(c.answered(FARM, 'Ginger')).toEqual(['u-bob']);
  });

  it('counts a postponed answer until its time comes', async () => {
    const w = world();
    const c = calls(w);
    await advanceTo(w, c, '10:40');
    w.way = going('u-ann', '10:41', 'postponed');
    expect(c.answered(FARM, 'Tiger')).toEqual(['u-ann']);
    await advanceTo(w, c, '10:50');
    expect(c.answered(FARM, 'Tiger')).toEqual([]);
  });

  it('a decline of another location’s visit is not restored as one of this', async () => {
    const visit = sentMessage({
      id: 'm-farm',
      shelf: 'visit',
      state: 'time_to_go',
      locationId: FARM,
      notificationIds: [],
      sentAt: at('10:40'),
    });
    const w = world({
      history: {
        messages: [visit, { ...visit, id: 'm-workshop', locationId: 'workshop', printerIds: [] }],
        presses: [
          {
            id: 'p1',
            channel: 'telegram',
            address: '4001',
            userId: 'u-ann',
            messageId: 'm-workshop',
            action: 'decline',
            at: at('10:41'),
          },
        ],
      },
    });
    w.clock.set(at('10:42'));
    const c = calls(w);
    await c.restore();
    expect(c.current(FARM)?.declined).toEqual([]);
  });
});

/**
 * The farm as the calls meet it: its changes run one at a time, and a change of "on my way"
 * waits for the listeners of `onMyWayChanged` before the next change runs. The listeners get 200 ms
 * here instead of the farm's 5 s.
 */
function farmQueue(hooks: FarmHooks, errors: string[]) {
  let queue: Promise<void> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const run = queue.then(task);
      queue = run.then(
        () => {},
        () => {},
      );
      return run;
    },
    publish: (change: OnMyWayChange) =>
      callSafely(
        hooks.onMyWayChanged,
        change,
        (error, tap) => errors.push(`${tap}: ${(error as Error).message}`),
        200,
      ),
  };
}

describe('refreshing the calls when someone’s "on my way" changes', () => {
  it('takes back a postponed answer that came due without the listener timing out', async () => {
    const w = world();
    const hooks = createFarmHooks();
    const errors: string[] = [];
    const farm = farmQueue(hooks, errors);
    // As the farm does: taking an answer back runs in its queue and tells the listeners.
    const c = calls(w, {
      cancelPostponed: (way) =>
        farm.run(async () => {
          w.cancelled.push(way);
          w.way = null;
          await farm.publish({
            locationId: FARM,
            onMyWay: null,
            ended: { reason: 'cancelled', userId: way.userId },
          });
        }),
    });
    refreshOnMyWayChanges(hooks, c, (error) => errors.push(String(error)));
    await advanceTo(w, c, '10:40');
    w.way = going('u-ann', '10:41', 'postponed');
    await advanceTo(w, c, '10:50');
    expect(errors).toEqual([]);
    expect(w.cancelled).toHaveLength(1);
    expect(c.current(FARM)?.waves).toEqual([{ at: at('10:50'), userIds: ['u-ann'] }]);
  });

  it('ends the visit of the person on the way without the listener timing out', async () => {
    const w = world();
    const hooks = createFarmHooks();
    const errors: string[] = [];
    const farm = farmQueue(hooks, errors);
    const c = calls(w, {
      visitDone: (locationId) =>
        farm.run(async () => {
          w.visitsDone.push(locationId);
          const way = w.way;
          w.way = null;
          await farm.publish({
            locationId,
            onMyWay: null,
            ended: { reason: 'visit', userId: way?.userId ?? null },
          });
        }),
    });
    refreshOnMyWayChanges(hooks, c, (error) => errors.push(String(error)));
    await advanceTo(w, c, '10:40');
    w.way = going('u-ann', '10:41');
    // The printers stop waiting with nobody recording a visit, and Ann is still on the way.
    for (const name of ['Mittens', 'Socks', 'Tiger']) w.cleared.add(name);
    await advanceTo(w, c, '10:45');
    expect(errors).toEqual([]);
    expect(w.visitsDone).toEqual([FARM]);
    expect(c.current(FARM)?.doneAt).toEqual(at('10:45'));
  });

  it('says when it looked at every location, for whoever tells people of the calls', async () => {
    const w = world();
    const seen: Array<string[] | undefined> = [];
    const c = calls(w, { afterPass: () => seen.push(c.current(FARM)?.printerIds) });
    await c.refresh();
    await advanceTo(w, c, '10:40');
    expect(seen).toEqual([undefined, ['Mittens', 'Socks', 'Tiger']]);
  });

  it('lets “On my way” go through while a pass waits for a slow read', async () => {
    const w = world();
    const hooks = createFarmHooks();
    const errors: string[] = [];
    const farm = farmQueue(hooks, errors);
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const c = calls(w, {
      onSite: async () => {
        reads += 1;
        if (reads === 1) await slow;
        return w.onSite;
      },
    });
    refreshOnMyWayChanges(hooks, c, (error) => errors.push(String(error)));
    w.clock.set(at('10:40'));
    const pass = c.refresh();
    w.way = going('u-ann', '10:40');
    await farm.run(() => farm.publish({ locationId: FARM, onMyWay: w.way, ended: null }));
    expect(errors).toEqual([]);
    release();
    await pass;
    // The answer reached the calls: the pass after it called nobody else.
    expect(c.current(FARM)?.waves).toEqual([{ at: at('10:40'), userIds: ['u-ann'] }]);
  });
});
