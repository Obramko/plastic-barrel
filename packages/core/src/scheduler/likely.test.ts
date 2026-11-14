import { describe, expect, it } from 'vitest';
import { decide } from './decide.ts';
import { exampleTime, workedExample } from './fixtures/worked-example.ts';
import { likelyDecisions } from './likely.ts';
import type { SchedulerInput, SchedulerPrinterState, StartDecision } from './model.ts';

const busy = (endsAt: Date, paused = false): SchedulerPrinterState => ({
  kind: 'busy',
  endsAt,
  plateId: 'handles',
  parts: ['handle'],
  paused,
});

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

/** Only these printers, the others left out of the example. */
function only(input: SchedulerInput, ids: string[]): SchedulerInput {
  return { ...input, printers: input.printers.filter((p) => ids.includes(p.id)) };
}

describe('likelyDecisions', () => {
  it('gives a printing printer the decision it would take once its plate is cleared', () => {
    const input = only(withState(workedExample(), 'luna', busy(exampleTime('21:00'))), ['luna']);
    const likely = likelyDecisions(input, decide(input));

    const decision = likely.get('luna') as StartDecision;
    expect(decision.kind).toBe('start');
    // Cleared on the 22:00 visit, so nothing heats before it.
    expect(decision.chosen.heatAt.getTime()).toBeGreaterThanOrEqual(exampleTime('22:00').getTime());
    expect(decision.passedOver.length).toBeGreaterThan(0);
  });

  it('leaves out ready, paused and unknown-end printers', () => {
    const paused = withState(workedExample(), 'luna', busy(exampleTime('21:00'), true));
    const unknown = withState(paused, 'mittens', busy(new Date(Number.NaN)));
    const likely = likelyDecisions(unknown, decide(unknown));

    expect(likely.has('luna')).toBe(false);
    expect(likely.has('mittens')).toBe(false);
    expect(likely.has('socks')).toBe(false);
  });

  it('counts the plates the run already gave to ready printers', () => {
    const base = only(withState(workedExample(), 'luna', busy(exampleTime('21:00'))), [
      'luna',
      'mittens',
    ]);
    // Enough work for one plate only: Mittens, ready now, takes it.
    const input: SchedulerInput = {
      ...base,
      orders: base.orders
        .filter((order) => order.id === 'mice')
        .map((order) => ({
          ...order,
          demand: order.demand.map((part) => ({ ...part, count: 8 })),
        })),
    };
    const decisions = decide(input);
    expect(decisions.find((d) => d.printerId === 'mittens')?.kind).toBe('start');

    expect(likelyDecisions(input, decisions).get('luna')?.kind).toBe('wait');
  });
});
