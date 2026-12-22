import { describe, expect, it } from 'vitest';
import { useExtras } from './uses.ts';

describe('what a use may send besides the necessary', () => {
  it('takes only its own extras, once each and in its own order', () => {
    expect(useExtras('part_suggestions', ['product_names', 'file_name', 'file_name'])).toEqual([
      'file_name',
      'product_names',
    ]);
    expect(useExtras('part_suggestions', [])).toEqual([]);
    expect(useExtras('part_suggestions', ['orders'])).toBeNull();
    expect(useExtras('colour_suggestions', ['file_name'])).toBeNull();
  });
});
