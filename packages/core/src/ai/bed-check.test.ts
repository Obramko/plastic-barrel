import { describe, expect, it } from 'vitest';
import { readBedCheck } from './bed-check.ts';

describe('readBedCheck', () => {
  it('reads one of the three words, however it is dressed', () => {
    expect(readBedCheck('empty')).toBe('empty');
    expect(readBedCheck(' not_empty\n')).toBe('not_empty');
    expect(readBedCheck('"Empty".')).toBe('empty');
    expect(readBedCheck('**cannot_tell**')).toBe('cannot_tell');
  });

  it('reads an answer that goes on to explain itself', () => {
    const answer = 'not_empty\n\nThe picture shows a cat wand handle, so the bed is not clear.';
    expect(readBedCheck(answer)).toBe('not_empty');
    expect(readBedCheck('**not_empty**: a cat wand handle')).toBe('not_empty');
    expect(readBedCheck('cannot_tell, it is dark')).toBe('cannot_tell');
  });

  it('trusts "empty" only on its own: what follows may take it back', () => {
    expect(readBedCheck('empty, apart from a cat wand handle')).toBe('cannot_tell');
  });

  it('takes anything else as an answer that tells nothing', () => {
    for (const answer of ['', 'The bed is empty', 'not empty', 'empty not_empty', '{}', 'yes']) {
      expect(readBedCheck(answer)).toBe('cannot_tell');
    }
  });
});
