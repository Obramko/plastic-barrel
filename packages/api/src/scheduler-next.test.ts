import { type DecideInput, decide, type NothingDecision } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';
import { playLocation } from './player-forecast.ts';
import type { PlayerSnapshot } from './player-input.ts';
import type { ConfirmDetails } from './player-runtime.ts';
import { schedulerNext } from './scheduler-next.ts';

// The cat room on the evening of 24 November: people leave at 21:00. Whiskers prints until 20:42;
// Mittens is free. One group of the Day queue holds a one-hour wand caps row and an eleven-hour
// wand handles row.
const presence = [
  { from: cats.at('08:00'), to: cats.at('21:00') },
  { from: cats.at('08:00', 1), to: cats.at('18:00', 1) },
];
const plates = [
  cats.plate('Wand caps x6', 1, { [cats.HANDLE]: 6 }),
  cats.plate('Wand handles x66', 11, { [cats.HANDLE]: 66 }),
];
const day = cats.queue(
  'Day',
  [cats.row('Day', ['Wand caps x6'], 600), cats.row('Day', ['Wand handles x66'], 600)],
  { ends: 'any' },
);
const whiskers = cats.printer('Whiskers', { queueIds: ['Day'] });
const mittens = cats.printer('Mittens', { queueIds: ['Day'] });
const until = cats.at('18:00', 1);

function evening(queues = [day]): PlayerSnapshot {
  const input = cats.input(cats.at('18:55'), [mittens], queues, {
    plates,
    location: {
      presence,
      presenceEnd: cats.at('21:00'),
      // The visit the farm plans for Whiskers' plate.
      visits: [
        {
          at: cats.at('20:42'),
          opensAt: cats.at('20:42'),
          latestAt: cats.at('21:00'),
          printerIds: ['whiskers'],
        },
      ],
    },
  });
  return {
    input,
    auto: [whiskers, mittens],
    busy: new Map([['whiskers', cats.at('20:42')]]),
    waiting: new Map([['whiskers', cats.at('20:42')]]),
    visitValues: {
      farmValues: {
        toleranceS: 30 * 60,
        intervalS: 0,
        idleAllowance: 0,
        clearMinS: 0,
        clearMaxS: 0,
        spoolChangeMaxS: 0,
      },
      people: {},
      lastVisitAt: {},
    },
  };
}

/** Each printer decided as if it alone were ready now, as the player's `suggestEach` does. */
function suggestEach(snapshot: PlayerSnapshot) {
  return vi.fn(async (ids: readonly string[]) => {
    const printers = snapshot.auto.filter((printer) => ids.includes(printer.id));
    const input: DecideInput = { ...snapshot.input, printers };
    return {
      decisions: printers.flatMap((printer) => decide({ ...input, printers: [printer] })),
      input,
    };
  });
}

function deps(snapshot: PlayerSnapshot, runner = new ForecastRunner()) {
  return {
    snapshot: async () => snapshot,
    suggestEach: suggestEach(snapshot),
    forecast: vi.fn((played: PlayerSnapshot, locationId: string) =>
      playLocation(runner, played, locationId, { until }),
    ),
  };
}

describe('what each printer in auto takes next (rethink spec 14.4)', () => {
  it('a printer that prints: its first planned start in the forecast, after the visit clears it', async () => {
    const snapshot = evening();
    const runner = new ForecastRunner();
    const bars = await playLocation(runner, snapshot, cats.LOCATION, { until });
    const next = await schedulerNext(deps(snapshot, runner), ['whiskers']);
    const planned = bars.starts.find((start) => start.printerId === 'whiskers');
    const [answer] = next;
    expect(answer?.decision.kind).toBe('start');
    if (answer?.decision.kind !== 'start') return;
    expect(answer.decision.plateId).toBe('Wand handles x66');
    expect([answer.decision.plateId, answer.decision.printAt]).toEqual([
      planned?.plateId,
      planned?.printAt,
    ]);
    expect(answer.clearedAt).toEqual(
      bars.visits.find((v) => v.printerIds.includes('whiskers'))?.at,
    );
    expect(answer.decision.sentence).toMatch(/^Whiskers takes Wand handles x66 from Day: /);
  });

  it('decided as if free now it would take the short caps: the answer the forecast replaces', async () => {
    const snapshot = evening();
    const { decisions } = await suggestEach(snapshot)(['whiskers']);
    expect(decisions[0]?.kind === 'start' && decisions[0].plateId).toBe('Wand caps x6');
  });

  it('a free printer keeps the decision as if it alone were ready now', async () => {
    const snapshot = evening();
    const asked = deps(snapshot);
    const next = await schedulerNext(asked, ['whiskers', 'mittens']);
    const { decisions } = await suggestEach(snapshot)(['mittens']);
    expect(next.map((one) => one.decision.printerId)).toEqual(['whiskers', 'mittens']);
    expect(next[1]).toMatchObject({ decision: decisions[0], clearedAt: null });
    expect(asked.suggestEach).toHaveBeenCalledWith(['mittens']);
  });

  it('when every printer prints, nothing is decided as if free and one forecast serves a location', async () => {
    const snapshot = evening();
    const asked = deps(snapshot);
    await schedulerNext(asked, ['whiskers']);
    expect(asked.suggestEach).not.toHaveBeenCalled();
    expect(asked.forecast).toHaveBeenCalledTimes(1);
  });

  it('a paused printer: its first start after the visit and the print it finishes', async () => {
    // Mittens paused for a look at 18:55 with half an hour of her print left.
    const snapshot: PlayerSnapshot = {
      ...evening(),
      held: new Map([
        ['mittens', { readyAt: cats.at('18:55'), action: 'look', printsOnS: 1800 } as const],
      ]),
    };
    const asked = deps(snapshot);
    const [answer] = await schedulerNext(asked, ['mittens']);
    expect(asked.suggestEach).not.toHaveBeenCalled();
    expect(answer?.decision.kind).toBe('start');
    if (answer?.decision.kind !== 'start') return;
    expect(answer.decision.printAt.getTime()).toBeGreaterThanOrEqual(cats.at('19:25').getTime());
    expect(answer.clearedAt?.getTime()).toBeGreaterThanOrEqual(cats.at('19:25').getTime());
  });

  it('a printer that prints and gets nothing in the forecast: nothing, with the forecast’s reason', async () => {
    const empty = cats.queue('Day', [], { ends: 'any' });
    const next = await schedulerNext(deps(evening([empty])), ['whiskers']);
    expect(next[0]?.decision).toMatchObject({
      kind: 'nothing',
      printerId: 'whiskers',
      why: 'empty',
      sentence: "Whiskers's queues hold nothing to print.",
    });
    expect(next[0]?.clearedAt).not.toBeNull();
  });

  it('a free printer the farm holds back says why, not what it would take if it were ready', async () => {
    const snapshot = evening();
    const heat: NothingDecision = {
      kind: 'nothing',
      printerId: 'mittens',
      why: 'heat',
      passedOver: [],
      sentence: 'Mittens has heaters on.',
    };
    const asked = { ...deps(snapshot), held: async () => [heat] };
    expect(await schedulerNext(asked, ['mittens'])).toMatchObject([
      { decision: heat, clearedAt: null },
    ]);
    expect(asked.suggestEach).not.toHaveBeenCalled();
  });

  it('a wait for the visit is over once its printer is no longer ready', async () => {
    const wait: NothingDecision = {
      kind: 'nothing',
      printerId: 'whiskers',
      why: 'together',
      passedOver: [],
      sentence: 'Whiskers waits.',
    };
    const asked = { ...deps(evening()), held: async () => [wait] };
    const [answer] = await schedulerNext(asked, ['whiskers']);
    // It prints, so its answer is the forecast's again, from when a visit clears it.
    expect(answer?.decision).not.toBe(wait);
    expect(answer?.clearedAt).not.toBeNull();
  });

  it('explains only the planned starts that wait for a person', async () => {
    const snapshot = evening();
    snapshot.auto = [{ ...whiskers, confirms: () => ['filament_unmapped'] }, mittens];
    const explained: ConfirmDetails = {
      loadedSpool: null,
      loadedTools: [],
      unmappedSlots: [
        {
          slot: 0,
          tool: null,
          filamentProfileId: 'tabby',
          filamentProfileName: 'Tabby PETG 20 December',
          suggestion: null,
        },
      ],
      notLinkedSlots: [],
    };
    const details = vi.fn(async () => explained);
    const next = await schedulerNext({ ...deps(snapshot), details }, ['whiskers', 'mittens']);
    expect(next.map((one) => one.details)).toEqual([explained, null]);
    expect(details).toHaveBeenCalledTimes(1);
    expect(details).toHaveBeenCalledWith(next[0]?.decision);
  });
});
