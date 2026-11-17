import {
  createFarmHooks,
  emptySnapshot,
  FakeClock,
  FakeScheduler,
  type FarmAction,
  type OnMyWay,
  type OnMyWayChange,
  type PrinterView,
  type TechnicalState,
} from '@plastic-barrel/core';
import type { HeaterAction } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import type { PrepHeat } from './dispatcher.ts';
import { VisitPreparation } from './visit-prep.ts';

const start = new Date('2026-11-17T18:00:00Z');
const MIN = 60_000;

function view(name: string, state: TechnicalState, extra: Partial<PrinterView> = {}): PrinterView {
  return {
    id: name,
    name,
    location: { id: 'farm', name: 'Farm' },
    mode: 'auto',
    needsCheck: null,
    state,
    snapshot: emptySnapshot('online'),
    remainingS: null,
    waitingSince: start,
    coolingUntil: null,
    coolingS: 0,
    ...extra,
  } as PrinterView;
}

interface FakeLease {
  printerId: string;
  auto: boolean;
  released: boolean;
}

function setup(
  options: {
    nozzleHeat?: boolean;
    lights?: Record<string, boolean>;
    prepHeats?: HeaterAction[];
    way?: OnMyWay | null;
    actions?: FarmAction[];
  } = {},
) {
  const clock = new FakeClock(start);
  const schedule = new FakeScheduler(clock);
  const hooks = createFarmHooks();
  let views = [
    view('Mittens', 'awaiting_clear'),
    view('Socks', 'idle', { needsCheck: { reason: 'restart' } }),
    view('Tiger', 'paused', { pauseCause: 'runout' }),
    view('Luna', 'printing', { remainingS: 3600, waitingSince: null }),
  ];
  const leases: FakeLease[] = [];
  const heated: PrepHeat[] = [];
  const takenBack: Array<{ heat: PrepHeat; spoolReplaced: boolean }> = [];
  const lightsFor: Array<string | null> = [];
  const prep = new VisitPreparation({
    clock,
    hooks,
    schedule,
    locations: () => ['farm'],
    views: () => views,
    view: (id) => views.find((candidate) => candidate.id === id) ?? null,
    onMyWay: () => options.way ?? null,
    blocks: () => ({}),
    lights: {
      openPrinterLease: ({ printerId, auto }) => {
        const lease: FakeLease = { printerId, auto, released: false };
        leases.push(lease);
        return {
          id: `${printerId}-${leases.length}`,
          renew: (next) => {
            lease.auto = next;
          },
          release: () => {
            lease.released = true;
          },
        };
      },
    },
    heat: {
      setNozzle: async (printerId, heater, targetC) => {
        const heat = { printerId, heater, setC: targetC, foundC: 0, setAt: clock.now() };
        heated.push(heat);
        return heat;
      },
      takeNozzleBack: async (heat, spoolReplaced) => {
        takenBack.push({ heat, spoolReplaced });
        return 'set';
      },
    },
    heatOf: async (printer) =>
      printer.pauseCause === 'runout' ? { heater: 'extruder', targetC: 220 } : null,
    nozzleHeatOn: () => options.nozzleHeat ?? true,
    lightsOn: async (userId) => {
      lightsFor.push(userId);
      return options.lights?.[userId ?? 'farm'] ?? true;
    },
    prepHeats: async () => options.prepHeats ?? [],
    actionsSince: async () => options.actions ?? [],
    onError: (error) => {
      throw error;
    },
  });
  const lit = () =>
    leases.filter((lease) => !lease.released && lease.auto).map((lease) => lease.printerId);
  const way = (userId: string, kind: 'going' | 'postponed' = 'going'): OnMyWay => ({
    id: `way-${userId}`,
    locationId: 'farm',
    userId,
    username: userId,
    since: clock.now(),
    until: new Date(clock.now().getTime() + 30 * MIN),
    via: 'bot',
    kind,
  });
  const change = async (change: Omit<OnMyWayChange, 'locationId'>) => {
    await hooks.onMyWayChanged.promise({ locationId: 'farm', ...change });
    await prep.idle();
  };
  const act = async (
    kind: FarmAction['kind'],
    printerId: string,
    userId: string | null,
    after: (current: PrinterView) => PrinterView,
  ) => {
    views = views.map((current) => (current.id === printerId ? after(current) : current));
    await hooks.actionRecorded.promise({
      id: `${kind}-${printerId}`,
      kind,
      printerId,
      printerName: printerId,
      locationId: 'farm',
      runId: null,
      userId,
      via: userId === null ? 'printer' : 'bot',
      at: clock.now(),
    });
    await prep.idle();
  };
  const cleared = (current: PrinterView) => ({
    ...current,
    state: 'idle' as const,
    waitingSince: null,
  });
  return {
    clock,
    schedule,
    hooks,
    prep,
    leases,
    heated,
    takenBack,
    lightsFor,
    lit,
    way,
    change,
    act,
    cleared,
  };
}

describe('VisitPreparation', () => {
  it("Ann's I'm going lights Mittens, Socks and Tiger, not Luna that prints, and heats Tiger", async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann'), ended: null });
    expect(t.lit()).toEqual(['Mittens', 'Socks', 'Tiger']);
    expect(t.heated).toEqual([expect.objectContaining({ printerId: 'Tiger', setC: 220 })]);
    expect(t.prep.heating('Tiger')).toBe(220);
    expect(t.lightsFor).toEqual(['ann']);
  });

  it('postponing starts nothing', async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann', 'postponed'), ended: null });
    expect(t.leases).toEqual([]);
    expect(t.heated).toEqual([]);
  });

  it('cancelling before anyone acted sets Tiger back and puts the lights out at once', async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann'), ended: null });
    t.clock.advance(5 * MIN);
    await t.change({ onMyWay: null, ended: { reason: 'cancelled', userId: 'ann' } });
    expect(t.lit()).toEqual([]);
    expect(t.takenBack).toEqual([{ heat: t.heated[0], spoolReplaced: false }]);
    expect(t.prep.heating('Tiger')).toBeNull();
  });

  it('running out before anyone acted ends it too', async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann'), ended: null });
    await t.change({ onMyWay: null, ended: { reason: 'timed_out', userId: 'ann' } });
    expect(t.lit()).toEqual([]);
    expect(t.takenBack).toHaveLength(1);
  });

  it('Bob taking over keeps it running, with his switch', async () => {
    const t = setup({ lights: { bob: false } });
    await t.change({ onMyWay: t.way('ann'), ended: null });
    await t.change({ onMyWay: t.way('bob'), ended: { reason: 'replaced', userId: 'ann' } });
    expect(t.takenBack).toEqual([]);
    expect(t.leases.filter((lease) => !lease.released).map((lease) => lease.auto)).toEqual([
      false,
      false,
      false,
    ]);
    expect(t.heated).toHaveLength(1);
  });

  it("Mittens' light goes off two minutes after its plate is cleared", async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann'), ended: null });
    await t.act('plate_cleared', 'Mittens', 'ann', t.cleared);
    await t.change({ onMyWay: null, ended: { reason: 'visit', userId: 'ann' } });
    await t.schedule.advance(2 * MIN - 1);
    expect(t.lit()).toContain('Mittens');
    await t.schedule.advance(1);
    expect(t.lit()).toEqual(['Socks', 'Tiger']);
  });

  it('the rest ends ten minutes after the last action and takes the heat back', async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann'), ended: null });
    await t.act('plate_cleared', 'Mittens', 'ann', t.cleared);
    await t.change({ onMyWay: null, ended: { reason: 'visit', userId: 'ann' } });
    await t.schedule.advance(5 * MIN);
    await t.act('check_confirmed', 'Socks', 'ann', (current) => ({ ...current, needsCheck: null }));
    await t.schedule.advance(10 * MIN - 1);
    await t.prep.idle();
    expect(t.lit()).toEqual(['Tiger']);
    expect(t.takenBack).toEqual([]);
    await t.schedule.advance(1);
    await t.prep.idle();
    expect(t.lit()).toEqual([]);
    expect(t.takenBack).toEqual([{ heat: t.heated[0], spoolReplaced: false }]);
  });

  it('spool replaced leaves the heat to the person', async () => {
    const t = setup();
    await t.change({ onMyWay: t.way('ann'), ended: null });
    await t.act('spool_replaced', 'Tiger', 'ann', (current) => current);
    expect(t.takenBack).toEqual([{ heat: t.heated[0], spoolReplaced: true }]);
    await t.change({ onMyWay: null, ended: { reason: 'visit', userId: 'ann' } });
    await t.schedule.advance(10 * MIN);
    await t.prep.idle();
    expect(t.takenBack).toHaveLength(1);
    expect(t.lit()).toEqual([]);
  });

  it('a first clear without an answer starts it, with the farm’s switch for the printer’s screen', async () => {
    const t = setup();
    await t.act('plate_cleared', 'Mittens', null, t.cleared);
    expect(t.lightsFor).toEqual([null]);
    expect(t.lit()).toEqual(['Socks', 'Tiger']);
    expect(t.heated).toHaveLength(1);
    await t.schedule.advance(10 * MIN);
    await t.prep.idle();
    expect(t.lit()).toEqual([]);
    expect(t.takenBack).toHaveLength(1);
  });

  it('visitNozzleHeat off heats nothing', async () => {
    const t = setup({ nozzleHeat: false });
    await t.change({ onMyWay: t.way('ann'), ended: null });
    expect(t.heated).toEqual([]);
    expect(t.prep.heating('Tiger')).toBeNull();
  });

  it('visitLights off for Ann lights nothing', async () => {
    const t = setup({ lights: { ann: false } });
    await t.change({ onMyWay: t.way('ann'), ended: null });
    expect(t.lit()).toEqual([]);
    expect(t.heated).toHaveLength(1);
  });

  it('a restart in the middle keeps the heat it set and still takes it back', async () => {
    const heat = {
      id: 'row-1',
      printerId: 'Tiger',
      printerName: 'Tiger',
      runId: null,
      heater: 'extruder',
      heaterKind: 'nozzle',
      purpose: 'visit_prep',
      userId: null,
      via: null,
      foundC: 0,
      setC: 220,
      actualC: 30,
      setAt: new Date(start.getTime() - 3 * MIN),
      reachedAt: start,
      endedAt: start,
      endReason: 'reached',
    } satisfies HeaterAction;
    const going = {
      id: 'way-ann',
      locationId: 'farm',
      userId: 'ann',
      username: 'ann',
      since: new Date(start.getTime() - 5 * MIN),
      until: new Date(start.getTime() + 25 * MIN),
      via: 'bot',
      kind: 'going',
    } satisfies OnMyWay;
    const t = setup({ prepHeats: [heat], way: going });
    await t.prep.restore();
    expect(t.heated).toEqual([]);
    expect(t.lit()).toEqual(['Mittens', 'Socks', 'Tiger']);
    expect(t.prep.heating('Tiger')).toBe(220);
    await t.change({ onMyWay: null, ended: { reason: 'cancelled', userId: 'ann' } });
    expect(t.takenBack).toEqual([
      { heat: expect.objectContaining({ printerId: 'Tiger', setC: 220 }), spoolReplaced: false },
    ]);
  });

  it('a restart with nobody on the way takes the heat back at once', async () => {
    const heat = {
      id: 'row-1',
      printerId: 'Tiger',
      printerName: 'Tiger',
      runId: null,
      heater: 'extruder',
      heaterKind: 'nozzle',
      purpose: 'visit_prep',
      userId: null,
      via: null,
      foundC: 0,
      setC: 220,
      actualC: 30,
      setAt: new Date(start.getTime() - 40 * MIN),
      reachedAt: null,
      endedAt: null,
      endReason: null,
    } satisfies HeaterAction;
    const t = setup({ prepHeats: [heat] });
    await t.prep.restore();
    expect(t.leases).toEqual([]);
    expect(t.takenBack).toHaveLength(1);
  });
});
