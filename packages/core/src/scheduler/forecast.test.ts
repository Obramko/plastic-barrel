import { describe, expect, it } from 'vitest';
import { exampleTime, workedExample } from './fixtures/worked-example.ts';
import { roundForecast } from './forecast.ts';
import type {
  Decision,
  SchedulerInput,
  SchedulerPrinter,
  SchedulerPrinterState,
  StartDecision,
} from './model.ts';

/** A start decision with only what the forecast reads: the printer and when the plate ends. */
function startEnding(printerId: string, endsAt: Date): Decision {
  return { printerId, kind: 'start', chosen: { endsAt } } as unknown as StartDecision;
}

/** Gives a printer another state, leaving the rest of the example as it is. */
function withState(
  input: SchedulerInput,
  printerId: string,
  state: SchedulerPrinterState,
): SchedulerInput {
  return {
    ...input,
    printers: input.printers.map((p) => (p.id === printerId ? { ...p, state } : p)),
  };
}

const busy = (endsAt: Date, paused = false): SchedulerPrinterState => ({
  kind: 'busy',
  endsAt,
  plateId: 'handles',
  parts: ['handle'],
  paused,
});

describe('roundForecast', () => {
  it("groups the worked example's finishes into 20:00, 22:00 and 08:00", () => {
    const decisions = [
      ...['luna', 'mittens', 'socks', 'tiger'].map((id) => startEnding(id, exampleTime('21:40'))),
      ...['ginger', 'nala'].map((id) => startEnding(id, exampleTime('21:50'))),
      ...['pumpkin', 'smokey'].map((id) => startEnding(id, exampleTime('06:20', 1))),
    ];
    const forecast = roundForecast(workedExample(), decisions);

    expect(forecast.computedAt).toEqual(workedExample().now);
    expect(forecast.advice).toEqual({});
    expect(forecast.locations.map((l) => l.locationId)).toEqual(['farm']);
    const [evening, night, morning] = forecast.locations[0]?.rounds ?? [];
    expect(evening?.at).toEqual(exampleTime('20:00'));
    expect(evening?.printers).toEqual([]);
    expect(night?.at).toEqual(exampleTime('22:00'));
    expect(night?.printers.map((p) => p.printerId).sort()).toEqual([
      'ginger',
      'luna',
      'mittens',
      'nala',
      'socks',
      'tiger',
    ]);
    expect(morning?.at).toEqual(exampleTime('08:00', 1));
    expect(morning?.printers.map((p) => p.printerId).sort()).toEqual(['pumpkin', 'smokey']);
    for (const p of night?.printers ?? []) {
      expect(p.action).toBe('clear');
      expect(p.likelyNext).toBeNull();
      expect(p.doneAt).toEqual(exampleTime('22:00'));
    }
  });

  it('a cooling plate is ready at the end of cooling', () => {
    const input = workedExample();
    const cooled = {
      ...input,
      printers: input.printers.map((p) => (p.id === 'luna' ? { ...p, coolingS: 30 * 60 } : p)),
    };
    const forecast = roundForecast(cooled, [startEnding('luna', exampleTime('21:40'))]);
    const [luna] = forecast.locations[0]?.rounds.flatMap((r) => r.printers) ?? [];
    expect(luna?.readyAt).toEqual(exampleTime('22:10'));
    expect(luna?.action).toBe('clear');
  });

  it('a paused printer is a spool change in the walk', () => {
    const input = withState(workedExample(), 'luna', busy(exampleTime('21:45'), true));
    const forecast = roundForecast(input, []);
    const night = forecast.locations[0]?.rounds.find(
      (r) => r.at.getTime() === exampleTime('22:00').getTime(),
    );
    const [luna] = night?.printers ?? [];
    expect(luna).toMatchObject({
      printerId: 'luna',
      action: 'spool_change',
      readyAt: exampleTime('21:45'),
    });
    // The round starts at 22:00 and a spool change takes the farm's 300 s at most.
    expect(luna?.doneAt).toEqual(new Date(exampleTime('22:00').getTime() + 300_000));
  });

  it('a busy printer without an estimate is left out', () => {
    const input = withState(workedExample(), 'luna', busy(new Date(Number.NaN)));
    const forecast = roundForecast(input, []);
    expect(forecast.locations[0]?.rounds.flatMap((r) => r.printers)).toEqual([]);
    expect(forecast.locations[0]?.rounds.length).toBeGreaterThan(0);
  });

  it('two locations give two lists', () => {
    const input = workedExample();
    const moved: SchedulerInput = {
      ...input,
      printers: input.printers.map((p) => (p.id === 'smokey' ? { ...p, locationId: 'shed' } : p)),
      lastVisitAt: { ...input.lastVisitAt, shed: null },
    };
    const forecast = roundForecast(moved, [startEnding('smokey', exampleTime('21:40'))]);
    expect(forecast.locations.map((l) => l.locationId)).toEqual(['farm', 'shed']);
    // Nobody is present at the shed: no rounds, and nothing to clear.
    expect(forecast.locations[1]?.rounds).toEqual([]);
    expect(forecast.locations[0]?.rounds.flatMap((r) => r.printers)).toEqual([]);
  });
});

describe('runout advice in the round forecast', () => {
  it('the forecast says change it now for a runout at 23:30 with the person leaving at 23:00', () => {
    const input = workedExample(exampleTime('21:30'));
    const tiger = input.printers.find((printer) => printer.id === 'tiger') as SchedulerPrinter;
    const farm = {
      ...input,
      printers: [
        {
          ...tiger,
          spool: { ...(tiger.spool as NonNullable<SchedulerPrinter['spool']>), remainingG: 50 },
          state: {
            kind: 'busy' as const,
            endsAt: exampleTime('01:30', 1),
            plateId: 'handles',
            parts: ['handle'],
            paused: false,
          },
        },
      ],
    };
    // 100 g left over four hours on a 50 g spool: it runs out at 23:30; nobody comes before 08:00.
    const forecast = roundForecast(farm, [], {
      running: [
        {
          printerId: 'tiger',
          plateId: 'handles',
          parts: ['handle'],
          endsAt: exampleTime('01:30', 1),
          filamentRemainingG: 100,
        },
      ],
      runoutIdleMaxS: 2 * 3600,
    });
    expect(forecast.advice.tiger).toEqual({
      advice: 'change_now',
      idleS: 8.5 * 3600,
      runoutAt: exampleTime('23:30'),
    });
  });
});
