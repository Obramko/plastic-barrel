import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import {
  ATTENTION_GROUP_ORDER,
  attentionGroups,
  attentionList,
  overrunS,
  pausedFilamentStuck,
  pausedWithoutFilament,
  printProgress,
  sightBatches,
} from './attention.ts';

const MIN = 60_000;

function ago(minutes: number): string {
  return new Date(TEST_NOW.getTime() - minutes * MIN).toISOString();
}

/** A print that ran `overMin` minutes past its slicer estimate, as the server sends it then. */
function overrun(overrides: Partial<PrinterView>, overMin: number): PrinterView {
  const base = printing(overrides, 0);
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: {
        ...base.snapshot.job,
        progress: 1,
        printDurationS: 3600 + overMin * 60,
        estimatedTotalS: 3600,
        pauseCause: null,
        message: null,
      },
    },
    remainingS: 0,
    endsAt: TEST_NOW.toISOString(),
  };
}

/** A paused printer whose one filament sensor reads as given. */
function pausedWith(
  overrides: Partial<PrinterView>,
  sensor: { kind: 'switch' | 'motion'; enabled: boolean; filamentDetected: boolean },
): PrinterView {
  const base = printer({ state: 'paused', ...overrides });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: { ...base.snapshot.job, state: 'paused', progress: 0.64 },
      filamentSensors: [{ name: 'runout', ...sensor }],
    },
  };
}

const EMPTY = { kind: 'switch' as const, enabled: true, filamentDetected: false };
/** A sensor that a PAUSE macro, or a person, has turned off. */
const OFF_EMPTY = { kind: 'switch' as const, enabled: false, filamentDetected: false };

function withPauseCause(view: PrinterView, pauseCause: 'runout' | 'jam' | null): PrinterView {
  return { ...view, snapshot: { ...view.snapshot, job: { ...view.snapshot.job, pauseCause } } };
}

describe('attentionList', () => {
  it('leaves out a printer whose only trouble is an open bed warning (spec 9.1)', () => {
    const crooked = printer({
      id: 'b',
      name: 'Mittens',
      warnings: [
        {
          id: '00000000-0000-4000-8000-0000000000a5',
          condition: 'bed_out_of_level',
          subject: 'controlled',
          severity: 'warning',
          message: '0.67 mm over 0.5 mm',
          value: 0.67,
          raisedAt: ago(30),
        },
      ],
    });
    expect(attentionList([crooked], TEST_NOW)).toEqual([]);
  });

  it('orders by the default groups: check, clear, load filament, paused, past estimate', () => {
    const list = attentionList(
      [
        overrun({ id: 'o', name: 'Oreo' }, 20),
        printer({ id: 'p', name: 'Pumpkin', state: 'paused', waitingSince: ago(5) }),
        pausedWith({ id: 'r', name: 'Biscuit', waitingSince: ago(2) }, EMPTY),
        printer({ id: 'f', name: 'Felix', state: 'awaiting_clear', waitingSince: ago(9) }),
        printer({
          id: 'e',
          name: 'Ember',
          state: 'error',
          needsCheck: null,
          snapshot: { ...printer().snapshot, stateMessage: 'Timer too close' },
        }),
        printer({
          id: 'c',
          name: 'Cleo',
          needsCheck: { reason: 'print_failed' },
          waitingSince: ago(1),
        }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => [item.printer.name, item.reason])).toEqual([
      ['Cleo', 'check'],
      ['Ember', 'error'],
      ['Felix', 'finished'],
      ['Biscuit', 'runout'],
      ['Pumpkin', 'paused'],
      ['Oreo', 'overrun'],
    ]);
  });

  it('leaves out a printer that is out of service, whatever it waits for', () => {
    const away = { mode: 'out_of_service' } as const;
    const list = attentionList(
      [
        printer({ id: 'f', name: 'Felix', state: 'awaiting_clear', waitingSince: ago(9), ...away }),
        printer({ id: 'e', name: 'Ember', state: 'error', ...away }),
        printer({
          id: 'c',
          name: 'Cleo',
          needsCheck: { reason: 'print_failed' },
          waitingSince: ago(1),
          ...away,
        }),
        overrun({ id: 'o', name: 'Oreo', ...away }, 20),
        printer({ id: 'p', name: 'Pumpkin', state: 'paused', waitingSince: ago(5) }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => item.printer.name)).toEqual(['Pumpkin']);
  });

  it('puts whoever has waited longest first within a reason', () => {
    const list = attentionList(
      [
        printer({ id: 'a', name: 'Alfie', state: 'awaiting_clear', waitingSince: ago(2) }),
        printer({ id: 'b', name: 'Bella', state: 'awaiting_clear', waitingSince: ago(30) }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => item.printer.name)).toEqual(['Bella', 'Alfie']);
  });

  it('counts as waiting only what the server says is waiting', () => {
    // The plate is to clear, but the server has not started the wait: it is not shown as waiting.
    const list = attentionList(
      [
        printer({ id: 'a', name: 'Alfie', state: 'awaiting_clear', waitingSince: null }),
        printing({ id: 'b', name: 'Bella' }, 30),
      ],
      TEST_NOW,
    );
    expect(list).toEqual([]);
  });

  it('lists a plate that cools after the ready plates, by when it is ready', () => {
    const soon = new Date(TEST_NOW.getTime() + 12 * MIN).toISOString();
    const sooner = new Date(TEST_NOW.getTime() + 4 * MIN).toISOString();
    const list = attentionList(
      [
        printer({
          id: 'k',
          name: 'Kitty',
          state: 'awaiting_clear',
          waitingSince: ago(3),
          coolingUntil: soon,
        }),
        // Waited less, but a shorter cooling time makes it ready first.
        printer({
          id: 's',
          name: 'Simba',
          state: 'awaiting_clear',
          waitingSince: ago(1),
          coolingUntil: sooner,
        }),
        overrun({ id: 'o', name: 'Oreo' }, 20),
        printer({
          id: 'f',
          name: 'Felix',
          state: 'awaiting_clear',
          waitingSince: ago(20),
          coolingUntil: ago(5),
        }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => [item.printer.name, item.reason])).toEqual([
      ['Felix', 'finished'],
      ['Simba', 'cooling'],
      ['Kitty', 'cooling'],
      ['Oreo', 'overrun'],
    ]);
    expect(list[2]?.coolingUntil).toEqual(new Date(soon));
    expect(list[0]?.coolingUntil).toBeNull();
  });

  it('treats a print past its estimate as its own reason, not as waiting', () => {
    const [item] = attentionList([overrun({ name: 'Whiskers' }, 20)], TEST_NOW);
    expect(item?.reason).toBe('overrun');
    expect(item?.overrunS).toBe(20 * 60);
    expect(item?.since).toBeNull();
  });
});

describe('load filament', () => {
  it('lists a pause with an enabled sensor that sees no filament as its own reason', () => {
    const [item] = attentionList(
      [pausedWith({ name: 'Biscuit', waitingSince: ago(4) }, EMPTY)],
      TEST_NOW,
    );
    expect(item?.reason).toBe('runout');
    expect(item?.since).toEqual(new Date(ago(4)));
  });

  it('lists a runout pause as no filament even after the sensor was turned off', () => {
    const view = withPauseCause(
      pausedWith({ name: 'Murka', waitingSince: ago(2) }, OFF_EMPTY),
      'runout',
    );
    expect(attentionList([view], TEST_NOW)[0]?.reason).toBe('runout');
  });

  it('lists a printer whose print ended on a runout under load filament', () => {
    const ended = printer({ name: 'Whiskers', filamentOut: true });
    expect(attentionList([ended], TEST_NOW)[0]?.reason).toBe('runout');
    expect(attentionList([printer({ name: 'Mittens' })], TEST_NOW)).toEqual([]);
  });

  it('lists an empty printer under load filament in auto only (untracked filament 6.3)', () => {
    const empty = { since: ago(30), by: 'by_hand' as const };
    const auto = printer({ name: 'Whiskers', mode: 'auto', empty });
    const [item] = attentionList([auto], TEST_NOW);
    expect(item?.reason).toBe('empty');
    expect(item?.since).toEqual(new Date(empty.since));
    expect(attentionList([printer({ name: 'Mittens', mode: 'manual', empty })], TEST_NOW)).toEqual(
      [],
    );
  });

  it('lists a printer with an empty head only when it stands because of it (per head 10.3)', () => {
    const tool = { spool: null, untracked: null, untrackedLast: null, empty: null };
    const mark = { since: ago(30), by: 'by_hand' as const };
    const twins = {
      name: 'Twins',
      mode: 'auto' as const,
      tools: [
        { ...tool, tool: 0 },
        { ...tool, tool: 1, empty: mark },
      ],
    };
    const list = (over: Partial<PrinterView>, lacking: Array<[string, number[]]>) =>
      attentionList([printer({ ...twins, ...over })], TEST_NOW, new Set(), new Map(lacking));
    const id = printer(twins).id;
    expect(list({}, [])).toEqual([]);
    expect(list({}, [[id, [1]]])).toMatchObject([
      { reason: 'empty', emptyTools: [1], since: new Date(mark.since) },
    ]);
    expect(list({ mode: 'manual' }, [[id, [1]]])).toEqual([]);
    expect(list({ state: 'printing' }, [[id, [1]]])).toEqual([]);
    // T1 ran out in a print that went on: the same, and T0's plates go on.
    const out = { filamentOut: true, filamentOutTool: 1 };
    expect(list(out, [])).toEqual([]);
    expect(list(out, [[id, [1]]])).toMatchObject([{ reason: 'empty', emptyTools: [1] }]);
  });

  it('keeps any other pause a plain pause', () => {
    const list = attentionList(
      [
        // The filament is there: someone paused it for another reason.
        pausedWith(
          { id: 'a', name: 'Alfie', waitingSince: ago(3) },
          { kind: 'switch' as const, enabled: true, filamentDetected: true },
        ),
        // An off sensor's reading says nothing (spec 4.10.7).
        pausedWith(
          { id: 'b', name: 'Bella', waitingSince: ago(2) },
          { kind: 'switch' as const, enabled: false, filamentDetected: false },
        ),
        // No sensor at all.
        printer({ id: 'c', name: 'Cleo', state: 'paused', waitingSince: ago(1) }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => item.reason)).toEqual(['paused', 'paused', 'paused']);
  });

  it('takes any one empty sensor of several as no filament', () => {
    const base = pausedWith({ waitingSince: ago(1) }, EMPTY);
    const view = {
      ...base,
      snapshot: {
        ...base.snapshot,
        filamentSensors: [
          { name: 'motion', kind: 'switch' as const, enabled: true, filamentDetected: true },
          { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: false },
        ],
      },
    };
    expect(attentionList([view], TEST_NOW)[0]?.reason).toBe('runout');
  });

  it('asks for the check first when a paused printer without filament also needs one', () => {
    const view = pausedWith(
      { waitingSince: ago(1), needsCheck: { reason: 'print_failed' } },
      EMPTY,
    );
    expect(attentionList([view], TEST_NOW)[0]?.reason).toBe('check');
  });
});

describe('"Spool replaced?" (main design 4.5.16)', () => {
  const asked = { since: ago(6), spoolId: '57' };

  it('lists a printer the farm asks about under load filament, while it prints on', () => {
    const list = attentionList([printing({ name: 'Socks', spoolQuestion: asked }, 0)], TEST_NOW);
    expect(list).toEqual([
      expect.objectContaining({ reason: 'spool_question', since: new Date(ago(6)) }),
    ]);
    expect(attentionGroups(list).map(({ group }) => group)).toEqual(['load_filament']);
  });

  it('lets what the printer waits for come first, and leaves out a printer out of service', () => {
    const waiting = printer({
      state: 'awaiting_clear',
      waitingSince: ago(1),
      spoolQuestion: asked,
    });
    expect(attentionList([waiting], TEST_NOW)[0]?.reason).toBe('finished');
    const resting = printer({ mode: 'out_of_service', spoolQuestion: asked });
    expect(attentionList([resting], TEST_NOW)).toEqual([]);
  });
});

describe('pausedFilamentStuck', () => {
  const stopped = { kind: 'motion', enabled: true, filamentDetected: false } as const;

  it('a jam the printer reports is a stuck filament, not a pause without filament', () => {
    const jam = withPauseCause(pausedWith({}, OFF_EMPTY), 'jam');
    expect(pausedFilamentStuck(jam)).toBe(true);
    expect(pausedWithoutFilament(jam)).toBe(false);
  });

  it('a motion sensor that feels no movement is stuck; an empty switch sensor wins', () => {
    expect(pausedFilamentStuck(pausedWith({}, stopped))).toBe(true);
    expect(pausedWithoutFilament(pausedWith({}, stopped))).toBe(false);
    expect(pausedFilamentStuck(pausedWith({}, EMPTY))).toBe(false);
  });
});

describe('a pause of a printer with a sensor on each head', () => {
  /** Paused on T0, with the filament gone from `out`. */
  const paused = (out: 'left' | 'right', sensorTools: Record<string, number>) => {
    const base = pausedWith({ sensorTools }, EMPTY);
    const tool = { spool: null, untracked: null, untrackedLast: null, empty: null };
    const sensor = (name: string) => ({
      name,
      kind: 'switch' as const,
      enabled: true,
      filamentDetected: name !== out,
    });
    return {
      ...base,
      tools: [
        { ...tool, tool: 0 },
        { ...tool, tool: 1 },
      ],
      snapshot: {
        ...base.snapshot,
        activeTool: 0,
        filamentSensors: [sensor('left'), sensor('right')],
      },
    };
  };
  const heads = { left: 0, right: 1 };

  it('goes by the head that prints and by the sensors of the whole printer', () => {
    expect(pausedWithoutFilament(paused('right', heads))).toBe(false);
    expect(pausedWithoutFilament(paused('left', heads))).toBe(true);
    expect(pausedWithoutFilament(paused('right', {}))).toBe(true);
  });
});

describe('pausedWithoutFilament', () => {
  it('is true only for a pause with an enabled sensor that sees no filament', () => {
    expect(pausedWithoutFilament(pausedWith({}, EMPTY))).toBe(true);
    expect(
      pausedWithoutFilament(
        pausedWith({}, { kind: 'switch' as const, enabled: true, filamentDetected: true }),
      ),
    ).toBe(false);
    expect(
      pausedWithoutFilament(
        pausedWith({}, { kind: 'switch' as const, enabled: false, filamentDetected: false }),
      ),
    ).toBe(false);
  });

  it('follows the pause cause the printer reports', () => {
    expect(pausedWithoutFilament(withPauseCause(pausedWith({}, OFF_EMPTY), 'runout'))).toBe(true);
    expect(pausedWithoutFilament(withPauseCause(pausedWith({}, OFF_EMPTY), null))).toBe(false);
    const runOut = withPauseCause(pausedWith({}, OFF_EMPTY), 'runout');
    expect(pausedWithoutFilament({ ...runOut, state: 'printing' })).toBe(false);
  });

  it('is false for a print that runs on, whatever its sensor says', () => {
    const view = pausedWith({}, EMPTY);
    expect(pausedWithoutFilament({ ...view, state: 'printing' })).toBe(false);
  });
});

describe('attentionGroups', () => {
  const list = () =>
    attentionList(
      [
        overrun({ id: 'o', name: 'Oreo' }, 20),
        printer({ id: 'p', name: 'Pumpkin', state: 'paused', waitingSince: ago(5) }),
        pausedWith({ id: 'r', name: 'Biscuit', waitingSince: ago(2) }, EMPTY),
        printer({ id: 'f', name: 'Felix', state: 'awaiting_clear', waitingSince: ago(9) }),
        printer({
          id: 'k',
          name: 'Kitty',
          state: 'awaiting_clear',
          waitingSince: ago(3),
          coolingUntil: new Date(TEST_NOW.getTime() + 12 * MIN).toISOString(),
        }),
        printer({ id: 'e', name: 'Ember', state: 'error' }),
        printer({
          id: 'c',
          name: 'Cleo',
          needsCheck: { reason: 'print_failed' },
          waitingSince: ago(1),
        }),
      ],
      TEST_NOW,
    );

  it('splits the list by what a person has to do, in the default order', () => {
    const groups = attentionGroups(list());
    expect(
      groups.map(({ group, items }) => [group, items.map((item) => item.printer.name)]),
    ).toEqual([
      ['check', ['Cleo', 'Ember']],
      ['clear', ['Felix', 'Kitty']],
      ['load_filament', ['Biscuit']],
      ['paused', ['Pumpkin']],
      ['overrun', ['Oreo']],
    ]);
  });

  it('leaves out the groups nobody is in', () => {
    const groups = attentionGroups(
      list().filter((item) => item.reason === 'overrun' || item.reason === 'check'),
    );
    expect(groups.map(({ group }) => group)).toEqual(['check', 'overrun']);
    expect(attentionGroups([])).toEqual([]);
  });

  it('follows another order when given one, keeping the order within each group', () => {
    const groups = attentionGroups(list(), [
      'overrun',
      'paused',
      'load_filament',
      'clear',
      'check',
    ]);
    expect(
      groups.map(({ group, items }) => [group, items.map((item) => item.printer.name)]),
    ).toEqual([
      ['overrun', ['Oreo']],
      ['paused', ['Pumpkin']],
      ['load_filament', ['Biscuit']],
      ['clear', ['Felix', 'Kitty']],
      ['check', ['Cleo', 'Ember']],
    ]);
  });

  it('names every group once in the default order', () => {
    expect(ATTENTION_GROUP_ORDER).toEqual(['check', 'clear', 'load_filament', 'paused', 'overrun']);
  });
});

describe('overrunS', () => {
  it('grows while no new view arrives', () => {
    const later = new Date(TEST_NOW.getTime() + 5 * MIN);
    expect(overrunS(overrun({}, 20), later)).toBe(25 * 60);
  });

  it('counts from the end time once it has passed, such as during a dropped stream', () => {
    const view = printing({}, 600);
    const later = new Date(TEST_NOW.getTime() + 13 * MIN);
    expect(overrunS(view, later)).toBe(3 * 60);
  });

  it('counts the slicer’s overrun only once the server’s own estimate has run out', () => {
    // The server still expects a minute more from the progress, though the slicer's hour is over.
    const base = printing({}, 60);
    const view = {
      ...base,
      snapshot: {
        ...base.snapshot,
        job: { ...base.snapshot.job, progress: 0.99, printDurationS: 4800, estimatedTotalS: 3600 },
      },
    };
    expect(overrunS(view, TEST_NOW)).toBeNull();
    expect(overrunS(view, new Date(TEST_NOW.getTime() + 3 * MIN))).toBe(2 * 60);
  });

  it('counts the overrun past the time from finished prints when the end comes from them', () => {
    const base = printing({ historyTotalS: 4500 }, 0);
    const view = {
      ...base,
      snapshot: {
        ...base.snapshot,
        job: { ...base.snapshot.job, progress: 1, printDurationS: 4800, estimatedTotalS: 3600 },
      },
    };
    expect(overrunS(view, TEST_NOW)).toBe(5 * 60);
  });

  it('gives a print a minute of grace before it is past its estimate', () => {
    expect(overrunS(printing({}, 0), TEST_NOW)).toBeNull();
    expect(overrunS(printing({}, 600), TEST_NOW)).toBeNull();
  });

  it('is null for a printer that does not print', () => {
    expect(overrunS(printer({ state: 'paused' }), TEST_NOW)).toBeNull();
  });
});

describe('printProgress', () => {
  it('is the time printed over the time from finished prints when there is one', () => {
    // An hour printed of the 80 minutes the finished prints took, though the file is 62 % through.
    expect(printProgress(printing({ historyTotalS: 4800 }))).toBe(0.75);
  });

  it('is the printer’s own progress without a time from finished prints', () => {
    expect(printProgress(printing())).toBe(0.62);
  });

  it('stays full once the print runs past the time from finished prints', () => {
    expect(printProgress(printing({ historyTotalS: 3000 }))).toBe(1);
  });
});

describe('sightBatches', () => {
  const backRoom = { id: '00000000-0000-4000-8000-0000000000b1', name: 'Back room' };
  const lost = (
    name: string,
    reason: 'reconnected' | 'restart' | 'restored' | 'print_failed',
    minutes: number,
  ) =>
    printer({
      id: name,
      name,
      location: backRoom,
      needsCheck: { reason },
      waitingSince: ago(minutes),
    });

  it('folds three or more printers of one location that lost sight into one batch', () => {
    const items = attentionList(
      [
        lost('Mittens', 'reconnected', 5),
        lost('Whiskers', 'reconnected', 4),
        lost('Tigger', 'restored', 6),
        lost('Socks', 'print_failed', 9),
        printer({
          id: 'Luna',
          name: 'Luna',
          needsCheck: { reason: 'reconnected' },
          waitingSince: ago(5),
        }),
      ],
      TEST_NOW,
    );
    const { batches, rest } = sightBatches(items);
    expect(batches).toHaveLength(1);
    const [batch] = batches;
    expect(batch?.location).toEqual(backRoom);
    expect(batch?.items.map((item) => item.printer.name)).toEqual([
      'Tigger',
      'Mittens',
      'Whiskers',
    ]);
    expect(batch?.since).toEqual(new Date(ago(4)));
    expect(rest.map((item) => item.printer.name)).toEqual(['Socks', 'Luna']);
  });

  it('leaves two such printers as they are', () => {
    const items = attentionList(
      [lost('Mittens', 'reconnected', 5), lost('Whiskers', 'reconnected', 4)],
      TEST_NOW,
    );
    const { batches, rest } = sightBatches(items);
    expect(batches).toEqual([]);
    expect(rest).toHaveLength(2);
  });
});
