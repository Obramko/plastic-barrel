import { describe, expect, it } from 'vitest';
import { HANDLES, MICE, POST, workedExample } from './fixtures/worked-example.ts';
import type { SchedulerInput } from './model.ts';
import { queuedVersions } from './queued-versions.ts';

const idOf = (input: SchedulerInput, name: string) => {
  const printer = input.printers.find((p) => p.name === name);
  if (printer === undefined) throw new Error(`no printer ${name}`);
  return printer.id;
};

describe('queuedVersions', () => {
  it('gives the versions of the plates that fit the printers and serve their queues', () => {
    const input = workedExample();
    expect(queuedVersions(input, [idOf(input, 'Ginger')])).toEqual(
      new Set([HANDLES.versionId, MICE.versionId]),
    );
    expect(queuedVersions(input, [idOf(input, 'Luna')])).toEqual(
      new Set([HANDLES.versionId, MICE.versionId, POST.versionId]),
    );
    expect(queuedVersions(input, [])).toEqual(new Set());
  });

  it('leaves out a plate no order of the printer’s queues still needs', () => {
    const input = workedExample();
    const done = {
      ...input,
      orders: input.orders.map((order) =>
        order.id === 'wands'
          ? { ...order, demand: order.demand.map((part) => ({ ...part, count: 0 })) }
          : order,
      ),
    };
    expect(queuedVersions(done, [idOf(input, 'Ginger')])).toEqual(new Set([MICE.versionId]));
  });

  it('leaves out the plates of a printer that serves no queue or has no profile', () => {
    const input = workedExample();
    const ginger = idOf(input, 'Ginger');
    const noQueue = {
      ...input,
      printers: input.printers.map((p) => (p.id === ginger ? { ...p, queueIds: [] } : p)),
    };
    const noProfile = {
      ...input,
      printers: input.printers.map((p) => (p.id === ginger ? { ...p, profileId: null } : p)),
    };
    expect(queuedVersions(noQueue, [ginger])).toEqual(new Set());
    expect(queuedVersions(noProfile, [ginger])).toEqual(new Set());
  });

  it('leaves out a plate that starts by hand only', () => {
    const input = workedExample();
    const twoTools = {
      ...HANDLES,
      slots: [
        { slot: 0, compatibleFilamentIds: null, material: 'PLA', filamentG: 50, feed: 'tool' },
        { slot: 1, compatibleFilamentIds: null, material: 'PLA', filamentG: 50, feed: 'tool' },
      ],
    } satisfies typeof HANDLES;
    const withTools = {
      ...input,
      plates: input.plates.map((plate) => (plate.id === HANDLES.id ? twoTools : plate)),
    };
    expect(queuedVersions(withTools, [idOf(input, 'Ginger')])).toEqual(new Set([MICE.versionId]));
  });
});
