import { describe, expect, it } from 'vitest';
import type { LotFilament } from './colour-rules.ts';
import { type CountedLot, colourGroups, countSteps, lotColourKey } from './stock-count.ts';

const pink: Record<string, LotFilament> = { body: { kind: 'named', namedColourId: 'pink' } };
const grey: Record<string, LotFilament> = { body: { kind: 'named', namedColourId: 'grey' } };

const free = (count: number, filaments = pink): CountedLot => ({ batchId: null, filaments, count });
const held = (batchId: string, count: number, filaments = pink): CountedLot => ({
  batchId,
  filaments,
  count,
});

describe('setting a part to the count a person made', () => {
  it('counted up from nothing, the parts go to a new free lot of the colour given', () => {
    expect(countSteps([], 7, {})).toEqual([{ batchId: null, filaments: {}, delta: 7 }]);
  });

  it('counted up, the parts go to free stock even when only batches hold the part', () => {
    expect(countSteps([held('b1', 2)], 5, pink)).toEqual([
      { batchId: null, filaments: pink, delta: 3 },
    ]);
  });

  it('counted down below the free count, only free stock changes', () => {
    expect(countSteps([free(6), held('b1', 4)], 7, pink)).toEqual([
      { batchId: null, filaments: pink, delta: -3 },
    ]);
  });

  it('counted down past free stock, the newest batch gives first', () => {
    expect(countSteps([free(1), held('b1', 4), held('b2', 3)], 2, pink)).toEqual([
      { batchId: null, filaments: pink, delta: -1 },
      { batchId: 'b2', filaments: pink, delta: -3 },
      { batchId: 'b1', filaments: pink, delta: -2 },
    ]);
  });

  it('counted to zero, every lot empties and nothing goes below zero', () => {
    expect(countSteps([free(2), held('b1', 1)], 0, pink)).toEqual([
      { batchId: null, filaments: pink, delta: -2 },
      { batchId: 'b1', filaments: pink, delta: -1 },
    ]);
  });

  it('the same count moves nothing', () => {
    expect(countSteps([free(2), held('b1', 1)], 3, pink)).toEqual([]);
  });

  it('a negative count is refused', () => {
    expect(() => countSteps([free(2)], -1, pink)).toThrow();
  });
});

describe('colours of a part on hand', () => {
  it('a missing role, an unknown one and repeated filament ids are the same colour', () => {
    expect(lotColourKey({ body: { kind: 'unknown' } })).toBe(lotColourKey({}));
    expect(lotColourKey({ body: { kind: 'filaments', filamentIds: ['2', '1', '2'] } })).toBe(
      lotColourKey({ body: { kind: 'filaments', filamentIds: ['1', '2'] } }),
    );
  });

  it('lots group by colour, free and held together, in the order they first appear', () => {
    const groups = colourGroups([free(2, grey), free(1), held('b1', 4), held('b2', 1, grey)]);
    expect(groups.map((group) => [group.filaments, group.lots.length])).toEqual([
      [grey, 2],
      [pink, 2],
    ]);
  });
});
