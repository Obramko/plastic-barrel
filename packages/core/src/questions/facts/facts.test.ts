import { describe, expect, it } from 'vitest';
import { catalogText } from './catalog.ts';
import type { FactContext } from './common.ts';
import { type HistoryInput, historyText } from './history.ts';
import { ordersText } from './orders.ts';
import { peopleText } from './people.ts';
import { type PrinterFacts, type PrintersInput, printersText } from './printers.ts';
import { queuesText } from './queues.ts';
import { type SpoolsInput, spoolsText } from './spools.ts';

const ctx: FactContext = {
  now: new Date('2026-12-22T14:00:00Z'),
  timeZone: 'Europe/Helsinki',
  search: '',
};

const printer = (name: string, over: Partial<PrinterFacts> = {}): PrinterFacts => ({
  id: name.toLowerCase(),
  name,
  location: { id: 'home', name: 'Cat house' },
  place: null,
  mode: 'auto',
  needsCheck: null,
  state: 'idle',
  snapshot: { stateMessage: null, job: { progress: null, pauseCause: null, message: null } },
  remainingS: null,
  endsAt: null,
  waitingSince: null,
  coolingUntil: null,
  warnings: [],
  spool: {
    material: 'PETG',
    colour: 'black',
    remainingG: 640,
    filamentName: null,
    vendor: null,
  },
  ...over,
});

const run = (printerId: string, plate = 'Wand handles') => ({
  printerId,
  plate: { name: plate },
  path: null,
  state: 'printing',
  startedByName: null,
  source: 'manager',
});

const farm: PrintersInput = {
  printers: [],
  runs: [],
  mode: { mode: 'on', changedAt: null, changedBy: null },
  next: [],
  hold: null,
  blocked: [],
};

const lineOf = (text: string, name: string) =>
  text.split('\n').find((line) => line.startsWith(`- ${name}`)) ?? '';

describe('printersText', () => {
  it('names what each tool holds on a printer that keeps a spool per tool', () => {
    const none = { spool: null, untracked: null, empty: null };
    const { spool } = printer('Tiger');
    const text = printersText(
      {
        ...farm,
        printers: [
          printer('Tiger', {
            spool: null,
            tools: [
              { ...none, tool: 0, untracked: { entries: [] } },
              { ...none, tool: 1, spool },
              { ...none, tool: 2, empty: { since: '2026-12-22T08:00:00Z' } },
            ],
          }),
        ],
      },
      ctx,
    );
    expect(lineOf(text, 'Tiger')).toContain(
      'T0: loaded filament is not tracked, T1: loaded PETG, black, 640 g left, T2: empty',
    );
  });

  it('says what Spoolman counts where the farm corrects the grams', () => {
    const { spool } = printer('Tiger');
    const facts = (spoolmanG: number) =>
      spool === null ? null : { ...spool, remainingG: 16.2, spoolmanG };
    const text = printersText(
      {
        ...farm,
        printers: [
          printer('Luna', { spool: facts(16.4) }),
          printer('Tiger', { spool: facts(118) }),
        ],
      },
      ctx,
    );
    expect(lineOf(text, 'Tiger')).toContain(
      'loaded PETG, black, 16 g left (Spoolman counts 118 g)',
    );
    expect(lineOf(text, 'Luna')).toMatch(/16 g left$/);
  });

  it('says what every printer does, until when and with what filament', () => {
    const text = printersText(
      {
        ...farm,
        printers: [
          printer('Luna', {
            state: 'printing',
            endsAt: '2026-12-22T16:40:00Z',
            snapshot: {
              stateMessage: null,
              job: { progress: 0.42, pauseCause: null, message: null },
            },
          }),
          printer('Tiger', { state: 'awaiting_clear', waitingSince: '2026-12-22T13:30:00Z' }),
          printer('Mia'),
        ],
        runs: [run('luna')],
        next: [
          {
            printerId: 'tiger',
            sentence: 'Starts "Feather clips" from Day.',
            clearedAt: '2026-12-22T15:00:00Z',
          },
        ],
      },
      ctx,
    );
    expect(text).toContain('Automatic starts are on.');
    expect(text).toContain('3 printers: 1 printing, 1 free (Mia).');
    expect(lineOf(text, 'Luna')).toBe(
      '- Luna (Cat house): printing; prints "Wand handles", started by the scheduler; 42% done; ends today 18:40 (in 2 h 40 min); loaded PETG, black, 640 g left',
    );
    expect(lineOf(text, 'Tiger')).toContain('waits since today 15:30 (30 min ago)');
    expect(lineOf(text, 'Tiger')).toContain(
      'next: after it is cleared today 17:00 (in 1 h): Starts "Feather clips" from Day.',
    );
  });

  it.each([
    [7, 'pass 3 of 7 of a file that repeats the plate, 42% of the pass done'],
    [null, 'pass 3 of a file that repeats the plate, 42% of the pass done'],
  ])('names the pass of a file that repeats its plate (%s)', (planned, words) => {
    const looping = printer('Luna', {
      state: 'printing',
      endsAt: planned === null ? null : '2026-12-22T16:40:00Z',
      passes: { number: 3, planned, progress: 0.42, endsAt: '2026-12-22T14:20:00Z' },
      snapshot: { stateMessage: null, job: { progress: 0.9, pauseCause: null, message: null } },
    });
    const text = printersText({ ...farm, printers: [looping], runs: [run('luna')] }, ctx);
    expect(lineOf(text, 'Luna')).toContain(
      `${words}, it ends today 16:20 (in 20 min); ${
        planned === null
          ? 'the number of passes is open'
          : 'the last pass ends today 18:40 (in 2 h 40 min)'
      }`,
    );
  });

  it('says why a printer does nothing', () => {
    const text = printersText(
      {
        ...farm,
        printers: [
          printer('Oscar', { needsCheck: { reason: 'print_failed' } }),
          printer('Mittens', {
            mode: 'out_of_service',
            repair: {
              since: '2026-12-21T08:00:00Z',
              name: 'tom',
              reasons: ['clogged_nozzle'],
              note: 'new nozzle\nordered',
            },
          }),
          printer('Simba', { state: 'offline', spool: null }),
          printer('Felix', {
            state: 'paused',
            snapshot: {
              stateMessage: null,
              job: { progress: 0.5, pauseCause: 'runout', message: null },
            },
          }),
          printer('Leo', {
            mode: 'manual',
            manualBy: { name: 'kit', since: '2026-12-22T08:00:00Z' },
          }),
          printer('Bella', { state: 'printing' }),
          printer('Nala', {
            state: 'error',
            snapshot: {
              stateMessage: 'Lost communication with MCU',
              job: { progress: null, pauseCause: null, message: null },
            },
          }),
        ],
        runs: [run('felix'), run('bella')],
      },
      ctx,
    );
    expect(lineOf(text, 'Oscar')).toContain('needs a check by a person');
    expect(lineOf(text, 'Mittens')).toContain(
      'out of service since yesterday 10:00, clogged nozzle, note: new nozzle ordered',
    );
    expect(lineOf(text, 'Simba')).toContain('offline');
    expect(lineOf(text, 'Simba')).not.toContain('ends');
    expect(lineOf(text, 'Felix')).toContain('the filament ran out');
    expect(lineOf(text, 'Leo')).toContain('manual mode since today 10:00, by kit');
    expect(lineOf(text, 'Bella')).toContain('end unknown');
    expect(lineOf(text, 'Nala')).toContain('the printer says: Lost communication with MCU');
  });

  it('tells the hold, the blocks and that automatic starts are off', () => {
    const text = printersText(
      {
        ...farm,
        mode: { mode: 'off', changedAt: '2026-12-22T07:00:00Z', changedBy: 'tom' },
        hold: {
          note: 'Vet day',
          setBy: 'kit',
          startedAt: '2026-12-22T06:00:00Z',
          endsAt: null,
        },
        blocked: [
          {
            name: 'Luna',
            stretches: [
              { from: '2026-12-22T20:00:00Z', to: '2026-12-23T05:00:00Z', notes: ['Quiet night'] },
            ],
          },
          { name: 'Tiger', stretches: [] },
        ],
      },
      ctx,
    );
    expect(text).toContain('Automatic starts are off since today 09:00, by tom');
    expect(text).toContain(
      'clearing hold by kit since today 08:00, until someone ends it): Vet day',
    );
    expect(text).toContain(
      'No prints on Luna from today 22:00 (in 6 h) to tomorrow 07:00 (in 15 h): Quiet night',
    );
    expect(text).not.toContain('Tiger');
  });
});

describe('the printers that are free', () => {
  it('counts apart the idle ones nothing may start on', () => {
    const text = printersText(
      {
        ...farm,
        printers: [
          printer('Mia'),
          printer('Tiger', { needsCheck: { reason: 'power_loss' } as PrinterFacts['needsCheck'] }),
          printer('Oscar'),
          printer('Kit'),
        ],
        blocked: [
          {
            name: 'Oscar',
            stretches: [{ from: '2026-12-22T13:00:00Z', to: '2026-12-22T17:00:00Z', notes: [] }],
          },
          {
            name: 'Kit',
            stretches: [{ from: '2026-12-22T20:00:00Z', to: '2026-12-22T21:00:00Z', notes: [] }],
          },
        ],
      },
      ctx,
    );
    expect(text).toContain(
      '4 printers: 0 printing, 2 free (Mia, Kit), 2 idle but not to be used yet (Tiger, Oscar).',
    );
  });
});

describe('peopleText', () => {
  it('names who comes, who is here and the visits', () => {
    const text = peopleText(
      {
        locations: [
          {
            id: 'home',
            name: 'Cat house',
            presence: [
              {
                userId: 'u1',
                username: 'tom',
                from: '2026-12-22T08:00:00Z',
                to: '2026-12-22T16:00:00Z',
              },
              {
                userId: null,
                username: null,
                from: '2026-12-23T08:00:00Z',
                to: '2026-12-23T16:00:00Z',
              },
            ],
            visits: [
              {
                at: '2026-12-22T15:00:00Z',
                userIds: ['u1'],
                printers: [{ printerId: 'tiger', action: 'clear', doneAt: '2026-12-22T15:01:00Z' }],
              },
              { at: '2026-12-23T09:00:00Z', userIds: [], printers: [] },
            ],
          },
          { id: 'barn', name: 'Barn', presence: [], visits: [] },
        ],
        printerNames: new Map([['tiger', 'Tiger']]),
        onHold: true,
      },
      ctx,
    );
    expect(text).toContain('Clearing is on hold');
    expect(text).toContain(
      '- at Cat house, tom: from today 10:00 to today 18:00 (in 2 h), here now',
    );
    expect(text).toContain('- at Cat house, working hours, no person named: from tomorrow 10:00');
    expect(text).toContain(
      '- at Cat house, visit today 17:00 (in 1 h) by tom: Tiger: clear the plate',
    );
    expect(text).toMatch(/visit tomorrow 11:00 \(in 19 h\):/);
    expect(text).toContain('- at Barn, nobody is expected today and tomorrow');
  });
});

describe('ordersText', () => {
  it('says how far an order is and when it is done', () => {
    const text = ordersText(
      {
        orders: [
          {
            id: 'o1',
            name: 'Christmas wands',
            state: 'active',
            deadline: '2026-12-24T10:00:00Z',
            dates: [{ deadline: '2026-12-24T10:00:00Z', quantity: 20, made: 12, covered: false }],
            target: { kind: 'product', productId: 'p1', kits: 20 },
            needs: [{ partId: 'h', required: 20, made: 12, printing: 4, left: 4 }],
          },
        ],
        forecast: [{ orderId: 'o1', at: '2026-12-25T10:00:00Z', late: true, dates: [] }],
        partNames: new Map([['h', 'Handle']]),
        productNames: new Map([['p1', 'Cat wand']]),
      },
      ctx,
    );
    expect(text).toContain('order "Christmas wands" for 20 × Cat wand');
    expect(text).toContain('deadline Thu 24 Dec 12:00');
    expect(text).toContain('about done Fri 25 Dec 12:00 (in 2 days 20 h); late for its deadline');
    expect(text).toContain('Handle: 12 of 20 made, 4 printing, 4 left to start');
  });

  it('says why an order has no end', () => {
    const deadline = '2026-12-24T10:00:00Z';
    const text = (noEnd: 'horizon' | 'caps' | 'unknown') =>
      ordersText(
        {
          orders: [
            {
              id: 'o1',
              name: 'Christmas wands',
              state: 'active',
              deadline,
              dates: [{ deadline, quantity: 20, made: 12, covered: false }],
              target: { kind: 'product', productId: 'p1', kits: 20 },
              needs: [],
            },
          ],
          forecast: [{ orderId: 'o1', at: null, noEnd, late: true, dates: [] }],
          partNames: new Map(),
          productNames: new Map(),
        },
        ctx,
      );
    expect(text('horizon')).toContain('its end is beyond what the farm can foresee; late');
    expect(text('caps')).toContain('its queues print fewer than it needs; late');
    expect(text('unknown')).toContain('its end is not known; late');
  });

  it('says how every date of an order is doing, the nearest one as its deadline', () => {
    const text = ordersText(
      {
        orders: [
          {
            id: 'o1',
            name: 'Christmas wands',
            state: 'active',
            deadline: null,
            dates: [
              { deadline: '2026-12-22T10:00:00Z', quantity: 5, made: 5, covered: true },
              { deadline: '2026-12-24T10:00:00Z', quantity: 10, made: 7, covered: false },
              { deadline: null, quantity: 5, made: 0, covered: false },
            ],
            target: { kind: 'product', productId: 'p1', kits: 20 },
            needs: [{ partId: 'h', required: 20, made: 12, printing: 4, left: 4 }],
          },
        ],
        forecast: [
          {
            orderId: 'o1',
            at: '2026-12-26T10:00:00Z',
            late: true,
            dates: [
              { deadline: '2026-12-24T10:00:00Z', at: '2026-12-25T10:00:00Z', late: true },
              { deadline: null, at: '2026-12-26T10:00:00Z', late: false },
            ],
          },
        ],
        partNames: new Map([['h', 'Handle']]),
        productNames: new Map([['p1', 'Cat wand']]),
      },
      ctx,
    );
    expect(text).toContain('nearest deadline Thu 24 Dec 12:00');
    expect(text).toMatch(/by today 12:00[^;,]*, 5 of 5 made, ready;/);
    expect(text).toMatch(
      /by Thu 24 Dec 12:00[^;,]*, 7 of 10 made, about done Fri 25 Dec 12:00[^;,]*, late;/,
    );
    expect(text).toMatch(/without a deadline, 0 of 5 made, about done Sat 26 Dec 12:00/);
  });

  it('tells the dates of a paused order and foresees nothing for it', () => {
    const text = ordersText(
      {
        orders: [
          {
            id: 'o1',
            name: 'Christmas wands',
            state: 'paused',
            deadline: '2026-12-26T10:00:00Z',
            dates: [
              { deadline: '2026-12-24T10:00:00Z', quantity: 10, made: 7, covered: false },
              { deadline: '2026-12-26T10:00:00Z', quantity: 5, made: 0, covered: false },
            ],
            target: { kind: 'part', partId: 'h', count: 15 },
            needs: [],
          },
        ],
        forecast: [],
        partNames: new Map([['h', 'Handle']]),
        productNames: new Map(),
      },
      ctx,
    );
    expect(text).toContain('There is no active order; 1 paused:');
    expect(text).toContain(
      'PAUSED order "Christmas wands" for 15 × Handle; nearest deadline Thu 24',
    );
    expect(text).toMatch(/7 of 10 made; by Sat 26 Dec 12:00[^;,]*, 0 of 5 made$/m);
  });
});

describe('queuesText', () => {
  it('lists what is left in every queue and says when one is empty', () => {
    const queue = {
      name: null,
      conditions: { type: 'group', op: 'and', not: false, children: [] },
      teams: [],
    };
    const text = queuesText(
      {
        owners: [
          {
            name: 'Cat house',
            kind: 'location',
            queues: [
              { ...queue, preset: 'night', rows: [], end: null } as never,
              {
                ...queue,
                preset: 'day',
                rows: [
                  {
                    orderId: 'o1',
                    plateIds: ['a', 'b'],
                    progress: { h: { target: 20, made: 12, printing: 4, left: 4 } },
                    done: false,
                  },
                  { orderId: null, plateIds: ['a'], progress: {}, done: true },
                ],
                end: { at: '2026-12-22T20:00:00Z', printS: 7200, plates: 2 },
              } as never,
            ],
          },
        ],
        plateNames: new Map([
          ['a', 'Handles 8'],
          ['b', 'Handles 4'],
        ]),
        partNames: new Map([['h', 'Handle']]),
        orderNames: new Map([['o1', 'Christmas wands']]),
        people: new Map(),
        productNames: new Map(),
        pauses: [],
      },
      ctx,
    );
    expect(text).toContain(
      'Queue "Night" of location Cat house: takes any plate; nothing left to print',
    );
    expect(text).toContain(
      'Queue "Day" of location Cat house: takes any plate; 1 rows; 2 plates left, 2 h of printing on one printer, about done today 22:00 (in 6 h)',
    );
    expect(text).toContain(
      '- row 1 in Day of location Cat house: "Handles 8" or "Handles 4", for order "Christmas wands"; Handle: 12 of 20 made, 4 printing, 4 left to start',
    );
  });
});

const spool = (
  id: string,
  colour: string,
  remainingG: number | null,
  over: Partial<SpoolsInput['spools'][number]> = {},
): SpoolsInput['spools'][number] => ({
  filament: {
    id,
    name: `Yarn ${id}`,
    vendor: 'Purr',
    material: 'PETG',
    colourHex: null,
    namedColour: colour,
    effect: null,
  },
  remainingG,
  state: 'new',
  printer: null,
  ...over,
});

describe('spoolsText', () => {
  it('adds up by material and by colour, and says where a spool is', () => {
    const text = spoolsText(
      {
        spoolman: 'available',
        total: 4,
        spools: [
          spool('1', 'black', 1000),
          spool('1', 'black', 400, { state: 'started', printer: { name: 'Luna' } }),
          spool('2', 'black', 2000),
          spool('3', 'white', null),
        ],
      },
      ctx,
    );
    expect(text).toContain('Total PETG: 4 spools, 3.4 kg (3400 g), weight unknown for 1');
    expect(text).toContain('Total PETG, black: 3 spools, 3.4 kg (3400 g)');
    expect(text).toContain(
      '- PETG, black, "Purr Yarn 1": 2 spools, 1.4 kg (1400 g), 1 started, in Luna',
    );
    expect(text).toContain('Total PETG, white: 1 spool, weight unknown');
  });

  it('says what Spoolman counts on a filament the farm corrects', () => {
    const spools = [{ ...spool('1', 'black', 16), spoolmanG: 118 }, spool('1', 'black', 1000)];
    const text = spoolsText({ spoolman: 'available', total: 2, spools }, ctx);
    expect(text).toContain('Total PETG, black: 2 spools, 1 kg (1016 g)\n');
    expect(text).toContain('2 spools, 1 kg (1016 g) (Spoolman counts 1.1 kg (1118 g)), ');
  });

  it('adds up by effect too, within the colour', () => {
    const matte = spool('2', 'white', 500);
    const text = spoolsText(
      {
        spoolman: 'available',
        total: 2,
        spools: [
          spool('1', 'white', 1000),
          { ...matte, filament: { ...matte.filament, effect: { name: 'matte' } } },
        ],
      },
      ctx,
    );
    expect(text).toContain('Total PETG, white: 2 spools, 1.5 kg (1500 g)');
    expect(text).toContain('Total PETG, white, matte: 1 spool, 500 g');
    expect(text).toContain('- PETG, white, matte, "Purr Yarn 2": 1 spool');
  });

  it('says when it does not know everything', () => {
    expect(spoolsText({ spoolman: 'unconfigured', total: 0, spools: [] }, ctx)).toContain(
      'no Spoolman connected',
    );
    const text = spoolsText(
      { spoolman: 'unavailable', total: 9, spools: [spool('1', 'black', 1)] },
      ctx,
    );
    expect(text).toContain('Spoolman does not answer now');
    expect(text).toContain("Only 1 of the farm's 9 spools");
  });
});

describe('catalogText', () => {
  it('says what a plate prints, how long and of what', () => {
    const text = catalogText(
      {
        plates: [
          {
            name: 'Handles 8',
            versions: [
              { id: 'v1', durationS: 60, historyS: null, yields: { h: 1 }, slots: [] },
              {
                id: 'v2',
                durationS: 9000,
                historyS: 7200,
                yields: { h: 8 },
                slots: [{ filamentProfileId: 'f', grams: 120.4 }],
              },
            ],
            currentVersionId: 'v2',
            lastPrintedAt: null,
          },
        ],
        parts: [
          { id: 'h', name: 'Handle' },
          { id: 'c', name: 'Clip' },
        ],
        products: [
          {
            name: 'Cat wand',
            lines: [
              { partId: 'h', quantity: 1 },
              { partId: 'c', quantity: 2 },
            ],
          },
        ],
        profiles: [{ id: 'f', name: 'Soft PETG', material: 'PETG' }],
      },
      ctx,
    );
    expect(text).toContain('Parts no plate prints: Clip');
    expect(text).toContain('- product "Cat wand": 1 × Handle, 2 × Clip');
    expect(text).toContain(
      '- plate "Handles 8": prints 8 × Handle; takes 2 h; 120 g of PETG (Soft PETG); never printed',
    );
  });
});

describe('historyText', () => {
  const past = (id: string, over: Partial<HistoryInput['runs'][number]> = {}) => ({
    id,
    printerName: 'Luna',
    plate: { name: 'Handles 8' },
    path: null,
    source: 'manager',
    startedByName: null,
    state: 'ended',
    outcome: 'complete',
    reason: null,
    yields: { h: 8 },
    rejects: {},
    reachedAt: { printing: '2026-12-21T08:00:00Z', ended: '2026-12-21T10:00:00Z' },
    createdAt: '2026-12-21T07:50:00Z',
    ...over,
  });

  it('adds up every day and names who started and cleared', () => {
    const text = historyText(
      {
        runs: [
          past('r1', { rejects: { h: 2 } }),
          past('r2', { outcome: 'error', reason: 'nozzle_clog', startedByName: 'tom' }),
          past('old', {
            reachedAt: { printing: '2026-12-10T08:00:00Z', ended: '2026-12-10T10:00:00Z' },
          }),
        ],
        cut: false,
        cleared: [{ runId: 'r1', by: 'kit', at: new Date('2026-12-21T11:00:00Z') }],
        partNames: new Map([['h', 'Handle']]),
      },
      ctx,
    );
    expect(text).toContain('The last 7 days: 2 prints ended.');
    expect(text).toContain('Prints by printer: Luna 2');
    expect(text).toContain(
      'Prints that ended yesterday: 2 (finished 1, failed 1); printed 8 × Handle (2 of them rejected); plates cleared: kit 1',
    );
    expect(text).toContain(
      '- Luna: "Handles 8", started yesterday 10:00 by the scheduler; finished yesterday 12:00 after 2 h; rejected 2 × Handle; cleared yesterday 13:00 by kit',
    );
    expect(text).toContain('by tom; failed yesterday 12:00 after 2 h; reason: nozzle clog');
  });
});

describe('historyText of a file that repeats its plate', () => {
  it('names the pass each print was', () => {
    const text = historyText(
      {
        runs: [
          {
            id: 'r3',
            printerName: 'Luna',
            plate: { name: 'Handles 8' },
            path: null,
            source: 'manager',
            startedByName: null,
            state: 'ended',
            outcome: 'complete',
            reason: null,
            yields: {},
            rejects: {},
            reachedAt: { printing: '2026-12-21T08:00:00Z', ended: '2026-12-21T10:00:00Z' },
            createdAt: '2026-12-21T07:50:00Z',
            loop: { pass: 3 },
          },
        ],
        cut: false,
        cleared: [],
        partNames: new Map(),
      },
      ctx,
    );
    expect(text).toContain('- Luna: "Handles 8", pass 3 of a file that repeats the plate, started');
  });
});

describe('a big farm', () => {
  it('keeps the totals of 200 spools and the filament asked about', () => {
    const spools = Array.from({ length: 200 }, (_, i) =>
      spool(`${i % 150}`, i % 150 === 149 ? 'малиновий' : `colour ${i % 150}`, 500),
    );
    const text = spoolsText(
      { spoolman: 'available', total: 200, spools },
      { ...ctx, search: 'малинового' },
    );
    expect(text.length).toBeLessThanOrEqual(12_000);
    expect(text).toContain('Total PETG: 200 spools, 100 kg (100000 g)');
    expect(text).toContain('PETG, малиновий, "Purr Yarn 149"');
    expect(text).toMatch(/\(and \d+ more that are not listed\)$/);
  });

  it('lists all 60 printers, without what each starts next when that does not fit', () => {
    const printers = Array.from({ length: 60 }, (_, i) => printer(`Kitten ${i}`));
    const next = printers.map(({ id }) => ({
      printerId: id,
      sentence: 'x'.repeat(300),
      clearedAt: null,
    }));
    const text = printersText({ ...farm, printers, next }, ctx);
    expect(text.length).toBeLessThanOrEqual(12_000);
    expect(text).toContain('60 printers: 0 printing, 60 free');
    expect(text.match(/^- Kitten/gm)).toHaveLength(60);
    expect(text).toContain('What each printer starts next is left out here.');
    expect(printersText({ ...farm, printers: printers.slice(0, 20), next }, ctx)).toContain(
      'next: ',
    );
  });
});
