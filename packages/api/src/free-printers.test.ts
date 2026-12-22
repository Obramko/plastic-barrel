import type { FarmAction, FreePrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { type DispatcherMessagesDeps, dispatcherMessages } from './free-printers.ts';
import type { PlayerRun } from './player-runtime.ts';

const at = (hhmm: string) => new Date(`2026-11-25T${hhmm}:00Z`);

function view(name: string, mode: FreePrinterView['mode'] = 'auto'): FreePrinterView {
  return { id: name, name, state: 'idle', mode, needsCheck: null, location: { id: 'farm' } };
}

function cleared(printer: string, hhmm: string): FarmAction {
  return {
    id: `clear-${printer}-${hhmm}`,
    kind: 'plate_cleared',
    printerId: printer,
    printerName: printer,
    locationId: 'farm',
    runId: null,
    userId: 'bob-id',
    via: 'bot',
    at: at(hhmm),
  };
}

const USERS = {
  'dina-id': { username: 'dina', permissions: ['printers.view', 'prints.dispatch'] },
  'ann-id': { username: 'ann', permissions: ['printers.view', 'prints.start'] },
  'bob-id': { username: 'bob', permissions: ['printers.view'] },
};

/**
 * Dina dispatches; Ann is an operator; the group chat is a group. Bob clears Mittens (Manual),
 * Socks and Tiger (auto) at 21:38. The player starts Socks and gives Tiger nothing.
 */
function deps(overrides: Partial<DispatcherMessagesDeps> = {}): DispatcherMessagesDeps {
  const run: PlayerRun = {
    at: at('21:42'),
    mode: 'on',
    snapshot: null,
    input: {
      printers: [{ id: 'Tiger', spool: { material: 'PLA', colour: 'white' } }],
    } as never,
    decisions: [
      { kind: 'start', printerId: 'Socks', outcome: 'started' },
      { kind: 'nothing', printerId: 'Tiger', why: 'colour', passedOver: [], outcome: 'none' },
    ] as never,
  };
  return {
    clock: { now: () => at('21:44') },
    farm: {
      views: () => [view('Mittens', 'manual'), view('Socks'), view('Tiger')] as never,
      locations: () => [{ id: 'farm', name: 'Cat house' }] as never,
    },
    actions: async () => [
      cleared('Mittens', '21:38'),
      cleared('Socks', '21:38'),
      cleared('Tiger', '21:38'),
    ],
    farmSettings: async () => ({
      freePrintersNoticeMin: 5,
      visitToleranceMin: 15,
      schedulerMode: 'on',
    }),
    userSettings: async () => ({ language: 'en', timeZone: 'UTC' }),
    blocked: () => false,
    player: () => run,
    channels: {
      listLinks: async () =>
        [
          {
            channel: 'telegram',
            address: '501',
            userId: 'dina-id',
            chatKind: 'private',
            notify: true,
          },
          {
            channel: 'telegram',
            address: '502',
            userId: 'ann-id',
            chatKind: 'private',
            notify: true,
          },
          {
            channel: 'telegram',
            address: '-503',
            userId: 'dina-id',
            chatKind: 'group',
            notify: true,
          },
        ] as never,
    },
    accounts: {
      getUser: async (id: string) => (USERS[id as keyof typeof USERS] ?? null) as never,
    },
    ...overrides,
  };
}

describe('the dispatcher feed of free printers (notifications design 8, plan 4.2)', () => {
  it('Dina hears of Mittens in Manual and Tiger that the player gives nothing; Ann and the group hear nothing', async () => {
    const items = await dispatcherMessages(deps(), 'telegram');
    expect(items.map((item) => item.address)).toEqual(['501']);
    expect(items[0]).toMatchObject({
      key: 'clear-Mittens-21:38',
      location: { id: 'farm', name: 'Cat house' },
      clearedAt: at('21:38'),
      clearedBy: ['bob'],
      schedulerOff: false,
      done: false,
      printers: [
        { id: 'Mittens', state: 'free', reason: { kind: 'manual' } },
        { id: 'Socks', state: 'other', reason: null },
        {
          id: 'Tiger',
          state: 'free',
          reason: { kind: 'nothing', why: 'colour', spool: { material: 'PLA', colour: 'white' } },
        },
      ],
    });
  });

  it('a printer with several tools says which one did not suit and which is empty', async () => {
    const tiger = {
      id: 'Tiger',
      spool: { material: 'T0 white PLA; T1 orange PLA', colour: null },
      heads: [
        { tool: 0, empty: false, spool: { material: 'PLA', colour: 'white' } },
        { tool: 1, empty: true, spool: null },
      ],
    };
    const passedOver = [{ queueId: 'day', why: 'colour', misfits: [0, 1] }];
    const run = {
      at: at('21:42'),
      mode: 'on',
      snapshot: null,
      input: { printers: [tiger] },
      decisions: [
        { kind: 'nothing', printerId: 'Tiger', why: 'colour', passedOver, outcome: 'none' },
      ],
    };
    const items = await dispatcherMessages(deps({ player: () => run as never }), 'telegram');
    expect(items[0]?.printers.find(({ id }) => id === 'Tiger')?.reason).toEqual({
      kind: 'nothing',
      why: 'colour',
      spool: { material: 'T0 white PLA', colour: null },
      emptyTools: [1],
    });
  });

  it('with the switch off every free printer is named, and the message says so', async () => {
    const off = deps({
      farmSettings: async () => ({
        freePrintersNoticeMin: 5,
        visitToleranceMin: 15,
        schedulerMode: 'off',
      }),
      player: () => null,
    });
    const [item] = await dispatcherMessages(off, 'telegram');
    expect(item?.schedulerOff).toBe(true);
    expect(item?.printers.map((printer) => [printer.id, printer.state, printer.reason])).toEqual([
      ['Mittens', 'free', null],
      ['Socks', 'free', null],
      ['Tiger', 'free', null],
    ]);
  });

  it('a printer under a print block is not free, and 0 minutes turns the messages off', async () => {
    const [blocked] = await dispatcherMessages(
      deps({ blocked: (printerId) => printerId === 'Mittens' }),
      'telegram',
    );
    expect(blocked?.printers[0]).toMatchObject({ id: 'Mittens', state: 'other' });
    const none = await dispatcherMessages(
      deps({
        farmSettings: async () => ({
          freePrintersNoticeMin: 0,
          visitToleranceMin: 15,
          schedulerMode: 'on',
        }),
      }),
      'telegram',
    );
    expect(none).toEqual([]);
  });

  it('a printer that waits to choose its plate together with others is not free: the player starts it', async () => {
    const run: PlayerRun = {
      at: at('21:42'),
      mode: 'on',
      snapshot: null,
      input: { printers: [] } as never,
      decisions: [
        { kind: 'start', printerId: 'Socks', outcome: 'started' },
        { kind: 'nothing', printerId: 'Tiger', why: 'together', outcome: 'none' },
      ] as never,
    };
    const [item] = await dispatcherMessages(deps({ player: () => run }), 'telegram');
    expect(item?.printers.map((printer) => [printer.id, printer.state, printer.reason])).toEqual([
      ['Mittens', 'free', { kind: 'manual' }],
      ['Socks', 'other', null],
      ['Tiger', 'other', null],
    ]);
  });
});
