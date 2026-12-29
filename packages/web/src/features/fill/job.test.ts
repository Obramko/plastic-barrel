import type { SourcePart } from '@plastic-barrel/fill';
import { describe, expect, it } from 'vitest';
import { askedOf, askKey, askOf, choicesOf, type FillJob } from './job.ts';
import { groupsOf, type How } from './plan.ts';

const PARTS = [
  { name: 'Handle', copies: 1 },
  { name: 'Clip', copies: 3 },
  { name: 'Bell', copies: 2 },
] as unknown as SourcePart[];
const printers = [{ profileId: 'tower', versionId: 'v1' }];
const wanted = { counts: [1, 5], most: true };

/** A job for what the page asks with these choices. */
function jobOf(how: How, perSet: number[]): FillJob {
  const groups = groupsOf(PARTS, how, perSet);
  const { versionId, ...request } = askOf('v1', groups, { wanted, spacing: 2, printers });
  return { versionId, request } as unknown as FillJob;
}

describe('the choices of a job', () => {
  it.each([
    ['sets', [2, 5, 1]],
    ['sets', [1, 0, 0]],
    ['sets', [0, 0, 0]],
    ['each', [1, 3, 2]],
    ['each', [1, 0, 2]],
  ] as const)('come back for %s of %j', (how, perSet) => {
    expect(choicesOf(jobOf(how, [...perSet]), PARTS)).toEqual({
      how,
      perSet,
      wanted,
      spacing: 2,
      printers,
    });
  });

  it('have the names of the parts, which are part of what was asked', () => {
    const names = ['Grip', 'Clip', 'Bell'];
    const ask = (own?: string[]) =>
      askOf('v1', groupsOf(PARTS, 'sets', [1, 1, 1]), {
        wanted,
        spacing: 2,
        printers,
        ...(own && { names: own }),
      });
    const { versionId, ...request } = ask(names);
    const job = { versionId, request } as unknown as FillJob;
    expect(choicesOf(job, PARTS)?.names).toEqual(names);
    expect(askKey(askedOf(job))).toBe(askKey(ask(names)));
    expect(askKey(ask())).not.toBe(askKey(ask(names)));
  });

  it('are none for a job that this page cannot have asked for', () => {
    const job = jobOf('sets', [2, 5]);
    job.request.groups.push({ items: [{ part: 0, count: 4 }] });
    expect(choicesOf(job, PARTS)).toBeNull();
    const twice = jobOf('sets', [2, 5]);
    twice.request.printers.push(...twice.request.printers);
    expect(choicesOf(twice, PARTS)).toBeNull();
  });

  it('a job compares equal to what was asked, whatever the order of its fields', () => {
    const job = jobOf('sets', [2, 5]);
    job.request.groups = job.request.groups.map(({ items }) => ({
      items: items.map(({ part, count }) => ({ count, part })),
    }));
    const asked = askOf('v1', groupsOf(PARTS, 'sets', [2, 5]), {
      wanted,
      spacing: 2,
      printers,
    });
    expect(askKey(askedOf(job))).toBe(askKey(asked));
  });

  it('a job compares equal to what was asked, whatever the order of its printers', () => {
    const two = [...printers, { profileId: 'mittens', versionId: 'v2' }];
    const ask = (order: typeof two) => askOf('v1', [], { wanted, spacing: 2, printers: order });
    expect(askKey(ask(two))).toBe(askKey(ask([...two].reverse())));
    expect(askKey(ask(two))).not.toBe(askKey(ask(printers)));
  });
});
