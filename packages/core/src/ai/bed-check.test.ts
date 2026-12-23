import { describe, expect, it } from 'vitest';
import { readBedCheck } from './bed-check.ts';

describe('readBedCheck', () => {
  it('reads one of the three words, however it is dressed', () => {
    expect(readBedCheck('empty')).toBe('empty');
    expect(readBedCheck(' not_empty\n')).toBe('not_empty');
    expect(readBedCheck('"Empty".')).toBe('empty');
    expect(readBedCheck('**cannot_tell**')).toBe('cannot_tell');
  });

  it('takes anything else as an answer that tells nothing', () => {
    for (const answer of ['', 'The bed is empty', 'not empty', 'empty not_empty', '{}', 'yes']) {
      expect(readBedCheck(answer)).toBe('cannot_tell');
    }
  });
});
