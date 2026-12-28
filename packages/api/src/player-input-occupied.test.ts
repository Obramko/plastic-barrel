import { setTimeout } from 'node:timers/promises';
import {
  type Presence,
  type PrinterView,
  type SchedulerInput,
  type SchedulerPrinter,
  type SchedulerPrinterState,
  type SettingContext,
  type SettingValues,
  waitsTogether,
} from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';
import { playLocation } from './player-forecast.ts';
import { PlayerInputs, type PlayerInputsDeps } from './player-input.ts';
import { stateOf } from './scheduler-input.ts';

const NOW = cats.at('17:00');
const UNTIL = cats.at('00:00', 4);

/** The cat room is staffed 08:00 to 18:00; the farm's snapshot knows today and tomorrow only. */
const day = (offset: number): Presence => ({
  locationId: cats.LOCATION,
  userId: null,
  from: cats.at('08:00', offset),
  to: cats.at('18:00', offset),
});

const busy = (endsAt: Date): SchedulerPrinterState => ({
  kind: 'busy',
  endsAt,
  plateId: null,
  parts: [],
  paused: false,
});

function schedulerPrinter(name: string, state: SchedulerPrinterState): SchedulerPrinter {
  return {
    id: name.toLowerCase(),
    name,
    locationId: cats.LOCATION,
    placeId: null,
    tags: [],
    profileId: cats.TABBY,
    power: null,
    preheatS: 0,
    startMeshS: 0,
    coolingS: 600,
    spool: null,
    state,
    settings: { runoutIdleMaxS: Number.POSITIVE_INFINITY },
    measurement: null,
  };
}

/** The player's snapshot of a cat room with these printers on a Day queue of wand handles. */
function snapshotOf(
  states: Record<string, SchedulerPrinterState>,
  options: {
    presence?: Presence[];
    block?: { printerId: string; until: Date | null };
    /** What the farm knows of a printer beside its state, by id; in auto when left out. */
    views?: Record<string, Partial<PrinterView>>;
    /** The rows of the Day queue; wand handles when left out. */
    rows?: Parameters<typeof cats.queue>[1];
    /** The printers cleared a minute ago. */
    cleared?: string[];
    /** The setting values the locations and queues hold. */
    values?: SettingValues;
    /** Printers with a queue of their own, and after how many ms the database answers for each. */
    ownQueues?: Record<string, number>;
  } = {},
) {
  const whole: SchedulerInput = {
    now: NOW,
    printers: Object.entries(states).map(([name, state]) => schedulerPrinter(name, state)),
    plates: cats.PLATES.map((plate) => ({
      id: plate.id,
      name: plate.name,
      profileId: plate.profileId,
      requiredTags: [],
      versionId: plate.versionId,
      bedTempC: 60,
      durationS: plate.printS ?? 0,
      historyS: null,
      filamentG: 40,
      yields: plate.yields,
      slots: [],
    })) as unknown as SchedulerInput['plates'],
    orders: [],
    presence: options.presence ?? [day(0), day(1)],
    people: {},
    farmValues: {
      toleranceS: 20 * 60,
      intervalS: 0,
      idleAllowance: 0,
      clearMinS: 0,
      clearMaxS: 0,
      spoolChangeMaxS: 0,
    },
    lastVisitAt: {},
    zones: { [cats.LOCATION]: 'UTC' },
    farmZone: 'UTC',
  };
  const block = options.block;
  const queue = cats.queue('Day', options.rows ?? [cats.row('Day', ['Wand handles x6'], 600)]);
  const deps = {
    schedulerInputs: { snapshot: async () => ({ input: whole }) },
    queues: {
      forPrinter: async (id: string) => {
        const answersIn = options.ownQueues?.[id];
        if (answersIn !== undefined) await setTimeout(answersIn);
        return {
          locationId: cats.LOCATION,
          ownOnly: false,
          own: answersIn === undefined ? [] : [cats.queue(`Own ${id}`, [])],
          location: [queue],
        };
      },
    },
    orders: {
      shelf: async () => ({
        orders: [],
        namedOf: () => null,
        world: () => ({ namedFilaments: new Map(), deltaE: 5 }),
      }),
    },
    spoolman: { filaments: async () => null },
    blocks: {
      featureOn: () => block !== undefined,
      inForce: () => (block === undefined ? {} : { [block.printerId]: { until: block.until } }),
      schedule: { stretches: () => [], printFits: () => true },
    },
    settings: {
      farm: async () => ({}),
      valuesForMany: async (contexts: SettingContext[]) => contexts.map(() => options.values ?? {}),
    },
    farm: {
      view: (id: string) => ({ mode: 'auto', ...options.views?.[id] }),
      hold: () => null,
    },
    farmActions: {
      since: async () =>
        (options.cleared ?? []).map((printerId) => ({
          kind: 'plate_cleared',
          printerId,
          at: new Date(NOW.getTime() - 60_000),
        })),
    },
    effects: { list: async () => [] },
    colours: {
      listNamed: async () => [],
      namedFilaments: async () => new Map(),
      listProfiles: async () => [],
    },
  } as unknown as PlayerInputsDeps;
  return new PlayerInputs(deps).snapshot();
}

/** When the forecast first starts a plate on a printer, over four days of presence. */
async function firstStart(
  snapshot: Awaited<ReturnType<typeof snapshotOf>>,
  printerId: string,
  presence: Presence[] = [day(0), day(1), day(2), day(3)],
): Promise<Date | null> {
  const forecast = await playLocation(new ForecastRunner(), snapshot, cats.LOCATION, {
    until: UNTIL,
    presence,
  });
  return forecast.starts.find((start) => start.printerId === printerId)?.printAt ?? null;
}

describe('a printer that prints is busy in the forecast, whether or not a visit is planned for it', () => {
  it('a plate that ends after the last known presence is cleared by the next visit after it', async () => {
    // The scratching post base ends at 19:00 tomorrow, an hour after the last window the farm knows.
    const snapshot = await snapshotOf({
      Whiskers: busy(cats.at('19:00', 1)),
      Mittens: { kind: 'ready' },
    });
    expect(snapshot.waiting.get('whiskers')).toEqual(cats.at('19:10', 1));
    expect(await firstStart(snapshot, 'whiskers')).toEqual(cats.at('08:00', 2));
    expect(await firstStart(snapshot, 'mittens')).toEqual(NOW);
  });

  it('with no presence known at all, it is free once its plate has cooled', async () => {
    const snapshot = await snapshotOf({ Whiskers: busy(cats.at('20:00')) }, { presence: [] });
    expect(await firstStart(snapshot, 'whiskers', [])).toEqual(cats.at('20:10'));
  });

  it('a print with no end known keeps its printer for the whole forecast', async () => {
    const snapshot = await snapshotOf({
      Whiskers: busy(new Date(Number.NaN)),
      Mittens: { kind: 'ready' },
    });
    expect([...(snapshot.endUnknown ?? [])]).toEqual(['whiskers']);
    expect(await firstStart(snapshot, 'whiskers')).toBeNull();
    expect(await firstStart(snapshot, 'mittens')).toEqual(NOW);
  });

  it('a print under a print block, which no visit takes before the block ends, is busy too', async () => {
    const states = { Whiskers: busy(cats.at('17:20')) };
    const until = cats.at('09:00', 1);
    const blocked = await snapshotOf(states, { block: { printerId: 'whiskers', until } });
    expect(await firstStart(blocked, 'whiskers')).toEqual(until);
    const open = await snapshotOf(states, { block: { printerId: 'whiskers', until: null } });
    expect(await firstStart(open, 'whiskers')).toBeNull();
  });

  it('the player itself decides only for the printer that is ready', async () => {
    const snapshot = await snapshotOf({
      Whiskers: busy(cats.at('19:00', 1)),
      Tom: busy(new Date(Number.NaN)),
      Mittens: { kind: 'ready' },
    });
    expect(snapshot.input.printers.map((printer) => printer.id)).toEqual(['mittens']);
  });
});

describe('whom a cleared printer waits for (rethink spec 7.3a)', () => {
  /** A printer whose plate or check has waited for a person for 22 hours. */
  const view = (change: Partial<PrinterView>): Partial<PrinterView> => ({
    mode: 'auto',
    state: 'awaiting_clear',
    needsCheck: null,
    waitingSince: cats.at('19:00', -1),
    coolingUntil: null,
    remainingS: null,
    ...change,
  });
  /** Two rows with different plates, so Whiskers has a choice to wait with. */
  const rows = [
    cats.row('Day', ['Wand handles x10'], 600),
    cats.row('Day', ['Feather clips x24'], 480),
  ];
  /** Whom Whiskers, cleared a minute ago, waits for with Murka in this state. */
  async function waitsFor(murka: Partial<PrinterView>) {
    const views: Record<string, Partial<PrinterView>> = { murka: view(murka) };
    const { input } = await snapshotOf(
      {
        Whiskers: { kind: 'ready' },
        Murka: stateOf(views.murka as PrinterView, NOW),
      },
      { views, rows, cleared: ['whiskers'] },
    );
    return waitsTogether(input).flatMap((one) => one.together?.withPrinterIds ?? []);
  }

  it('for a printer in auto with a finished plate on it', async () => {
    expect(await waitsFor({})).toEqual(['murka']);
  });

  it('23 December: not for a manual printer that still needs a check', async () => {
    const check = { reason: 'print_failed' as const };
    expect(await waitsFor({ mode: 'manual', state: 'idle', needsCheck: check })).toEqual([]);
  });

  it('not for a manual printer with a finished plate, nor for one in repair', async () => {
    expect(await waitsFor({ mode: 'manual' })).toEqual([]);
    expect(await waitsFor({ mode: 'out_of_service' })).toEqual([]);
  });

  it('not for a printer in auto that needs a check, is off the network or holds no filament', async () => {
    const check = { reason: 'print_failed' as const };
    expect(await waitsFor({ needsCheck: check })).toEqual([]);
    expect(await waitsFor({ state: 'offline' })).toEqual([]);
    expect(await waitsFor({ empty: { since: NOW, by: 'person' } as never })).toEqual([]);
  });

  it('keeps the manual printer in the planned visits: a person still goes to it', async () => {
    const views = { murka: view({ mode: 'manual' }) };
    const { input } = await snapshotOf(
      { Whiskers: { kind: 'ready' }, Murka: stateOf(views.murka as PrinterView, NOW) },
      { views, rows, cleared: ['whiskers'] },
    );
    const visits = input.locations.get(cats.LOCATION)?.visits ?? [];
    expect(visits.flatMap((visit) => visit.printerIds)).toEqual(['murka']);
  });
});

describe('what a queue takes from a group first (order dates spec)', () => {
  it('hands the player each queue’s value, the location’s where the queue has none', async () => {
    const snapshot = await snapshotOf(
      { Whiskers: { kind: 'ready' } },
      { values: { location: { [cats.LOCATION]: { groupPick: 'least_idle' } } } },
    );
    expect(snapshot.input.groupPick).toEqual(new Map([['Day', 'least_idle']]));
    const own = await snapshotOf(
      { Whiskers: { kind: 'ready' } },
      {
        values: {
          location: { [cats.LOCATION]: { groupPick: 'least_idle' } },
          queue: { Day: { groupPick: 'missing_part' } },
        },
      },
    );
    expect(own.input.groupPick).toEqual(new Map([['Day', 'missing_part']]));
  });
});

describe('a forecast asked for again', () => {
  it('is reused, in whatever order the database answers for the printers', async () => {
    const states = { Whiskers: { kind: 'ready' }, Mittens: { kind: 'ready' } } as const;
    const rows = [cats.row('Day', ['Wand handles x6'], 600)];
    const runner = new ForecastRunner();
    const play = async (ownQueues: Record<string, number>) =>
      playLocation(runner, await snapshotOf(states, { rows, ownQueues }), cats.LOCATION, {
        until: UNTIL,
      });
    const first = await play({ whiskers: 0, mittens: 20 });
    expect(first.starts.length).toBeGreaterThan(0);
    expect(await play({ whiskers: 20, mittens: 0 })).toBe(first);
  });
});
