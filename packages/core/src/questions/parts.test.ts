import { describe, expect, it } from 'vitest';
import { ACCESS_PARTS, offeredParts, shownParts } from './parts.ts';
import { FARM_TOPICS } from './topics.ts';

describe('the parts an AI client may see', () => {
  it('offers a part to whoever may read one of its topics', () => {
    expect(offeredParts(['queues'])).toEqual(['production']);
    expect(offeredParts(['catalog', 'orders'])).toEqual(['orders', 'customers', 'stock']);
    expect(offeredParts([])).toEqual([]);
    expect(offeredParts(FARM_TOPICS.map(({ id }) => id))).toEqual(ACCESS_PARTS);
  });

  it('keeps what is still offered, and customers only with their orders', () => {
    expect(shownParts(['customers', 'stock', 'cats'], ACCESS_PARTS)).toEqual(['stock']);
    expect(shownParts(['stock', 'customers', 'orders'], ACCESS_PARTS)).toEqual([
      'orders',
      'customers',
      'stock',
    ]);
    expect(shownParts(['orders', 'printers'], ['printers'])).toEqual(['printers']);
  });
});
