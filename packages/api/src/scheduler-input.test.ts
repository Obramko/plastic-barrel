import type { PrinterView } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchedulerInputs, stateOf } from './scheduler-input.ts';
import { SettingsService } from './settings.ts';
import { createTestApp, type TestApp } from './test-app.ts';

const now = new Date('2026-10-31T11:45:00Z');

/** The fields `stateOf` reads; the rest of a view does not matter here. */
function view(
  state: PrinterView['state'],
  job: 'printing' | 'standby',
  mode = 'auto',
  remainingS: number | null = null,
): PrinterView {
  return {
    mode,
    state,
    needsCheck: null,
    remainingS,
    endsAt: new Date('2026-10-31T12:00:00Z'),
    snapshot: { job: { state: job } },
  } as unknown as PrinterView;
}

describe('the scheduler state of a printer', () => {
  it('a print warming up for its start is busy, not heating by hand', () => {
    for (const mode of ['auto', 'manual']) {
      expect(stateOf(view('heating', 'printing', mode), now)).toMatchObject({
        kind: 'busy',
        paused: false,
      });
    }
    expect(stateOf(view('heating', 'standby'), now)).toEqual({
      kind: 'unavailable',
      reason: 'heating_by_hand',
    });
  });

  it('a start under way is busy, whatever the printer does before the print', () => {
    for (const state of ['heating', 'idle'] as const) {
      expect(stateOf(view(state, 'standby', 'auto', 3600), now)).toMatchObject({
        kind: 'busy',
        endsAt: new Date('2026-10-31T12:00:00Z'),
        paused: false,
      });
    }
  });

  it('a paused print needs a spool only when it paused for a runout or its spool is empty', () => {
    const paused = view('paused', 'standby');
    expect(stateOf(paused, now)).toMatchObject({ kind: 'busy', paused: true, needsSpool: false });
    expect(stateOf({ ...paused, pauseCause: 'runout' }, now)).toMatchObject({ needsSpool: true });
    expect(stateOf({ ...paused, pauseCause: 'jam' }, now)).toMatchObject({ needsSpool: false });
    const empty = {
      id: null,
      filamentId: null,
      material: 'PLA',
      colour: 'black',
      remainingG: 0,
      initialG: 1000,
      source: 'manual' as const,
    };
    expect(stateOf({ ...paused, spool: empty }, now)).toMatchObject({ needsSpool: true });
  });

  it('says since when a plate or a check waits for a person', () => {
    const since = new Date('2026-10-31T11:00:00Z');
    const waiting = { ...view('awaiting_clear', 'standby'), waitingSince: since };
    expect(stateOf(waiting, now)).toEqual({
      kind: 'unavailable',
      reason: 'not_cleared',
      readyAt: since,
    });
    const cooled = new Date('2026-10-31T11:30:00Z');
    expect(stateOf({ ...waiting, coolingUntil: cooled }, now)).toMatchObject({ readyAt: cooled });
    expect(stateOf(view('awaiting_clear', 'standby'), now)).toMatchObject({ readyAt: now });
    const check = { ...view('idle', 'standby'), needsCheck: { reason: 'print_cancelled' } };
    expect(stateOf(check as PrinterView, now)).toEqual({
      kind: 'unavailable',
      reason: 'needs_check',
      readyAt: now,
    });
    const manual = view('awaiting_clear', 'standby', 'manual');
    expect(stateOf(manual, now)).toEqual({ kind: 'unavailable', reason: 'manual', readyAt: now });
    expect(stateOf(view('idle', 'standby', 'manual'), now)).toEqual({
      kind: 'unavailable',
      reason: 'manual',
    });
  });
});

describe('the scheduler input', () => {
  let t: TestApp;
  let sim: MoonrakerSim;
  let inputs: SchedulerInputs;

  beforeAll(async () => {
    t = await createTestApp();
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    inputs = new SchedulerInputs({
      farm: t.farm,
      hooks: t.hooks,
      clock: t.clock,
      settings: new SettingsService(t.settings, t.clock),
      schedules: t.schedules,
      accounts: t.accounts,
      queues: t.queues,
    });
  });

  afterAll(async () => {
    inputs?.close();
    await t?.close();
    await sim?.stop();
  });

  it('scheduler input gives each printer the queues it serves', async () => {
    const mittens = (
      await t.printers.create({
        adapter: 'moonraker',
        name: 'Mittens',
        baseUrl: sim.url,
        apiKey: 'cat-key',
      })
    ).id;
    const whiskers = (
      await t.printers.create({
        adapter: 'moonraker',
        name: 'Whiskers',
        baseUrl: sim.url,
        apiKey: 'cat-key',
      })
    ).id;
    await t.farm.reload(mittens);
    await t.farm.reload(whiskers);
    const main = (await t.queues.top()).id;
    const cafe = (await t.queues.create({ name: 'Cat Café', partsOrder: 'part_by_part' })).id;
    await t.queues.setServing(mittens, [main, cafe]);
    await t.queues.setServing(whiskers, [cafe]);

    const built = await inputs.build();
    expect(built.queues).toEqual([
      {
        id: main,
        name: 'Main',
        priority: 1,
        partsOrder: 'balanced_kits',
        printerIds: [mittens],
      },
      {
        id: cafe,
        name: 'Cat Café',
        priority: 2,
        partsOrder: 'part_by_part',
        printerIds: [mittens, whiskers],
      },
    ]);
    const byName = Object.fromEntries(built.printers.map((printer) => [printer.name, printer]));
    expect(byName.Mittens?.queueIds).toEqual([main, cafe]);
    expect(byName.Whiskers?.queueIds).toEqual([cafe]);
  });

  it('follows a queue change without waiting for the stored inputs to age', async () => {
    const before = await inputs.build();
    const cafe = before.queues.find((queue) => queue.name === 'Cat Café');
    const whiskers = before.printers.find((printer) => printer.name === 'Whiskers');
    if (cafe === undefined || whiskers === undefined) throw new Error('Setup is missing');
    await t.queues.setServing(whiskers.id, []);
    await t.hooks.queueChanged.promise({ queueId: cafe.id });
    const after = await inputs.build();
    expect(after.printers.find((printer) => printer.name === 'Whiskers')?.queueIds).toEqual([]);
  });

  it('marks the stretch someone said they have time for free, and leaves the rest busy', async () => {
    const luna = await t.createUser('luna', 'purr-purr-purr', ['operator']);
    const locationId = (await t.locations.list())[0]?.id ?? '';
    const now = t.clock.now().getTime();
    const hour = (n: number) => new Date(now + n * 3_600_000);
    const by = { id: luna.id, name: 'luna' };
    const base = { userId: luna.id, locationId };
    await t.schedules.addChange(
      { ...base, kind: 'coming', from: hour(0), to: hour(4) },
      by,
      hour(0),
    );
    await t.schedules.addChange({ ...base, kind: 'free', from: hour(0), to: hour(2) }, by, hour(0));
    await t.hooks.presenceChanged.promise({ locationId, change: null });
    const built = await inputs.build();
    expect(
      built.presence
        .filter((stretch) => stretch.userId === luna.id)
        .map(({ from, to, free }) => ({ from, to, free: free === true })),
    ).toEqual([
      { from: hour(0), to: hour(2), free: true },
      { from: hour(2), to: hour(4), free: false },
    ]);
    // The visits still see one stretch: the windows are the same.
    expect((await inputs.presenceFor(locationId, hour(0))).windows).toEqual([
      { from: hour(0), to: hour(4) },
    ]);
  });
});
