import { describe, expect, it } from 'vitest';
import { exampleTime, workedExample } from '../scheduler/fixtures/worked-example.ts';
import type {
  SchedulerInput,
  SchedulerPrinter,
  SchedulerPrinterState,
} from '../scheduler/model.ts';
import { runoutAdviceAt, visitForecast } from './forecast.ts';

/** The printers named print until the given times; the rest of the example stays as it is. */
function printingUntil(input: SchedulerInput, ends: Record<string, Date>): SchedulerInput {
  return {
    ...input,
    printers: input.printers.map((p) => {
      const endsAt = ends[p.id];
      return endsAt === undefined ? p : { ...p, state: busy(endsAt) };
    }),
  };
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

const busy = (endsAt: Date, paused = false, needsSpool = false): SchedulerPrinterState => ({
  kind: 'busy',
  endsAt,
  plateId: 'handles',
  parts: ['handle'],
  paused,
  needsSpool,
});

describe('visitForecast', () => {
  it("groups the worked example's finishes into 22:00 and 08:00, with no visit at 20:00", () => {
    const ends = Object.fromEntries([
      ...['luna', 'mittens', 'socks', 'tiger'].map((id) => [id, exampleTime('21:40')]),
      ...['ginger', 'nala'].map((id) => [id, exampleTime('21:50')]),
      ...['pumpkin', 'smokey'].map((id) => [id, exampleTime('06:20', 1)]),
    ]);
    const forecast = visitForecast(printingUntil(workedExample(), ends));

    expect(forecast.computedAt).toEqual(workedExample().now);
    expect(forecast.advice).toEqual({});
    expect(forecast.locations.map((l) => l.locationId)).toEqual(['farm']);
    const visits = forecast.locations[0]?.visits ?? [];
    expect(visits).toHaveLength(2);
    const [night, morning] = visits;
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

  it('nobody comes for a plate that clears itself', () => {
    const endsAt = exampleTime('21:40');
    const plain = visitForecast(printingUntil(workedExample(), { luna: endsAt }));
    const state = { ...busy(endsAt), clearsItself: true } as SchedulerPrinterState;
    const forecast = visitForecast(withState(workedExample(), 'luna', state));
    const visited = (one: typeof plain) =>
      one.locations.flatMap(({ visits }) => visits.flatMap(({ printers }) => printers));
    expect(visited(plain).some((printer) => printer.printerId === 'luna')).toBe(true);
    expect(visited(forecast).some((printer) => printer.printerId === 'luna')).toBe(false);
  });

  it('a cooling plate is ready at the end of cooling', () => {
    const input = workedExample();
    const cooled = {
      ...input,
      printers: input.printers.map((p) => (p.id === 'luna' ? { ...p, coolingS: 30 * 60 } : p)),
    };
    const forecast = visitForecast(printingUntil(cooled, { luna: exampleTime('21:40') }));
    const [luna] = forecast.locations[0]?.visits.flatMap((v) => v.printers) ?? [];
    expect(luna?.readyAt).toEqual(exampleTime('22:10'));
    expect(luna?.action).toBe('clear');
  });

  it('a printer paused for its spool is a spool change in the walk', () => {
    // Paused at some time before: `endsAt` reads as the end if it resumed now, three hours off.
    const now = exampleTime('20:30');
    const input = withState(workedExample(now), 'luna', busy(exampleTime('23:30'), true, true));
    const forecast = visitForecast(input);
    const night = forecast.locations[0]?.visits.find(
      (v) => v.at.getTime() === exampleTime('22:00').getTime(),
    );
    const [luna] = night?.printers ?? [];
    expect(luna).toMatchObject({
      printerId: 'luna',
      action: 'spool_change',
      readyAt: now,
    });
    // The visit is called at 22:00 and a spool change takes the farm's 300 s at most.
    expect(luna?.doneAt).toEqual(new Date(exampleTime('22:00').getTime() + 300_000));
  });

  it('a paused printer without an estimate still needs its spool', () => {
    const input = withState(workedExample(), 'luna', busy(new Date(Number.NaN), true, true));
    const [luna] = visitForecast(input).locations[0]?.visits.flatMap((v) => v.printers) ?? [];
    expect(luna?.action).toBe('spool_change');
  });

  it('a printer paused for a reason the farm does not know is a look in the walk, not a spool change', () => {
    // Its own firmware paused it and said nothing; its spool has plenty left.
    const now = exampleTime('20:30');
    const input = withState(workedExample(now), 'luna', busy(exampleTime('23:30'), true));
    const values = { ...input.farmValues, clearMaxS: 90 };
    const forecast = visitForecast({ ...input, farmValues: values });
    const [luna] = forecast.locations[0]?.visits.flatMap((v) => v.printers) ?? [];
    expect(luna).toMatchObject({ printerId: 'luna', action: 'look', readyAt: now });
    // A look takes as long as a clear.
    expect(luna?.doneAt).toEqual(new Date(exampleTime('22:00').getTime() + 90_000));
  });

  it('a plate that waits to be cleared goes in the walk, and a check with it', () => {
    const input = withState(
      withState(workedExample(exampleTime('20:05')), 'luna', {
        kind: 'unavailable',
        reason: 'not_cleared',
        readyAt: exampleTime('19:50'),
      }),
      'tiger',
      { kind: 'unavailable', reason: 'needs_check', readyAt: exampleTime('19:55') },
    );
    const [visit] = visitForecast(input).locations[0]?.visits ?? [];
    expect(visit?.at).toEqual(exampleTime('20:05'));
    expect(visit?.printers.map((p) => [p.printerId, p.readyAt])).toEqual([
      ['luna', exampleTime('19:50')],
      ['tiger', exampleTime('19:55')],
    ]);
  });

  it('a printer that sits out for another reason is left out', () => {
    const input = withState(workedExample(), 'luna', { kind: 'unavailable', reason: 'offline' });
    expect(visitForecast(input).locations[0]?.visits).toEqual([]);
  });

  it('a busy printer without an estimate is left out', () => {
    const input = withState(workedExample(), 'luna', busy(new Date(Number.NaN)));
    const forecast = visitForecast(input);
    expect(forecast.locations[0]?.visits).toEqual([]);
  });

  it('two locations give two lists', () => {
    const input = workedExample();
    const moved: SchedulerInput = {
      ...input,
      printers: input.printers.map((p) => (p.id === 'smokey' ? { ...p, locationId: 'shed' } : p)),
      lastVisitAt: { ...input.lastVisitAt, shed: null },
    };
    const forecast = visitForecast(printingUntil(moved, { smokey: exampleTime('21:40') }));
    expect(forecast.locations.map((l) => l.locationId)).toEqual(['farm', 'shed']);
    // Nobody is present at the shed: no visits, and nothing to clear.
    expect(forecast.locations[1]?.visits).toEqual([]);
    expect(forecast.locations[0]?.visits).toEqual([]);
  });
});

describe('a print block in the visit forecast (spec 5.12)', () => {
  const now = exampleTime('20:30');
  const planned = (input: SchedulerInput, options: Parameters<typeof visitForecast>[1]) =>
    visitForecast(input, options).locations.flatMap(({ visits }) =>
      visits.flatMap((visit) => visit.printers.map((printer) => printer.printerId)),
    );
  const blocks = { luna: { until: null } };
  const waiting = withState(workedExample(now), 'luna', {
    kind: 'unavailable',
    reason: 'not_cleared',
    readyAt: exampleTime('20:00'),
  });

  it('leaves out a blocked printer that waits for a person, as the next visit does', () => {
    expect(planned(waiting, {})).toContain('luna');
    expect(planned(waiting, { blocks })).not.toContain('luna');
  });

  it('leaves out a blocked printer that still prints', () => {
    const printing = withState(workedExample(now), 'luna', busy(exampleTime('21:00')));
    expect(planned(printing, {})).toContain('luna');
    expect(planned(printing, { blocks })).not.toContain('luna');
  });

  it('keeps a paused print, which a block leaves alone', () => {
    const paused = withState(workedExample(now), 'luna', busy(exampleTime('21:00'), true));
    expect(planned(paused, { blocks })).toContain('luna');
  });

  it('keeps a blocked printer when blocked prints call people', () => {
    expect(planned(waiting, { blocks, blockedPrintsCall: true })).toContain('luna');
  });

  it('keeps a printer whose block has ended', () => {
    expect(planned(waiting, { blocks: { luna: { until: exampleTime('20:00') } } })).toContain(
      'luna',
    );
  });
});

describe("the owner's afternoon on the engine (review 6.3)", () => {
  const afternoon = (leaves: string) => {
    const input = workedExample(exampleTime('16:00'));
    const busyUntil = { mittens: '16:19', luna: '17:01' } as Record<string, string>;
    return visitForecast({
      ...input,
      printers: input.printers
        .filter((printer) => printer.id in busyUntil)
        .map((printer) => ({
          ...printer,
          state: busy(exampleTime(busyUntil[printer.id] as string)),
        })),
      presence: [0, 1].map((days) => ({
        locationId: 'farm',
        userId: null,
        from: exampleTime('08:00', days),
        to: exampleTime(leaves, days),
      })),
      lastVisitAt: { farm: exampleTime('14:15') },
      farmValues: {
        ...input.farmValues,
        toleranceS: 45 * 60,
        intervalS: 30 * 60,
        clearMinS: 15,
        clearMaxS: 90,
      },
    }).locations[0]?.visits;
  };

  it('with someone there until 20:00 one visit is called at 17:00:45', () => {
    const visits = afternoon('20:00');
    expect(visits).toHaveLength(1);
    expect(visits?.[0]?.at).toEqual(new Date(exampleTime('17:01').getTime() - 15_000));
    expect(visits?.[0]?.printers.map((p) => [p.printerId, p.doneAt])).toEqual([
      ['mittens', new Date(exampleTime('17:02').getTime() + 15_000)],
      ['luna', new Date(exampleTime('17:03').getTime() + 45_000)],
    ]);
  });

  it('with the farm empty from 17:00 the second printer waits for the morning', () => {
    expect(afternoon('17:00')?.map((visit) => visit.at)).toEqual([
      exampleTime('16:19'),
      exampleTime('08:00', 1),
    ]);
  });
});

describe('runout advice in the visit forecast', () => {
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
    // The spool runs out at 23:30, the printer allows two hours idle, and nobody comes before 08:00.
    const forecast = visitForecast(
      {
        ...farm,
        printers: farm.printers.map((printer) => ({
          ...printer,
          settings: { ...printer.settings, runoutIdleMaxS: 2 * 3600 },
        })),
      },
      { runouts: [{ printerId: 'tiger', at: exampleTime('23:30') }] },
    );
    expect(forecast.advice.tiger).toEqual({
      advice: 'change_now',
      // Until the visit is done with the spool: 08:00 and the 300 s of the change.
      idleS: 8.5 * 3600 + 300,
      runoutAt: exampleTime('23:30'),
    });
  });
});

describe('runout advice for a spool that ran out or should have', () => {
  const at2130 = () => {
    const input = workedExample(exampleTime('21:30'));
    return {
      ...input,
      printers: input.printers.map((printer) => ({
        ...printer,
        settings: { ...printer.settings, runoutIdleMaxS: 12 * 3600 },
      })),
    };
  };

  it('gives no advice to a printer paused for its spool: the pause asks for the change', () => {
    // Tiger paused for a runout at 21:10; its old estimate still says 21:12.
    const input = withState(at2130(), 'tiger', busy(exampleTime('01:30', 1), true, true));
    const forecast = visitForecast(input, {
      runouts: [{ printerId: 'tiger', at: exampleTime('21:12') }],
    });
    expect(forecast.advice).toEqual({});
  });

  it('says change it now, never leave it, for an estimate already past while tiger prints', () => {
    const input = withState(at2130(), 'tiger', busy(exampleTime('01:30', 1)));
    const forecast = visitForecast(input, {
      runouts: [{ printerId: 'tiger', at: exampleTime('21:12') }],
    });
    expect(forecast.advice.tiger?.advice).toBe('change_now');
  });

  it('still says leave it for a runout to come within the limit', () => {
    const input = withState(at2130(), 'tiger', busy(exampleTime('01:30', 1)));
    const forecast = visitForecast(input, {
      runouts: [{ printerId: 'tiger', at: exampleTime('23:30') }],
    });
    expect(forecast.advice.tiger?.advice).toBe('leave_it');
  });
});

describe('runoutAdviceAt', () => {
  it('says change the spool now for a start whose spool runs out with nobody coming for long', () => {
    const input = workedExample(exampleTime('21:30'));
    const advice = runoutAdviceAt(input, 'tiger', exampleTime('23:30'), {
      runoutIdleMaxS: 2 * 3600,
    });
    expect(advice).toEqual({
      advice: 'change_now',
      idleS: 8.5 * 3600 + 300,
      runoutAt: exampleTime('23:30'),
      swapAt: exampleTime('08:05', 1),
    });
  });

  it('says leave it when someone swaps the spool within the limit', () => {
    const input = workedExample(exampleTime('21:30'));
    const advice = runoutAdviceAt(input, 'tiger', exampleTime('23:30'), {
      runoutIdleMaxS: 12 * 3600,
    });
    expect(advice?.advice).toBe('leave_it');
  });

  it('gives nothing for a printer it does not know', () => {
    const input = workedExample(exampleTime('21:30'));
    expect(runoutAdviceAt(input, 'nobody', exampleTime('23:30'), {})).toBeNull();
  });
});
