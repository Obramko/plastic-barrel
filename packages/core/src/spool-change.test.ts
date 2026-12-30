import { describe, expect, it } from 'vitest';
import { parseSpoolChangeDetail, spoolChangeDetail } from './spool-change.ts';

describe('the times of “Change the spool now”', () => {
  const at = new Date('2026-10-27T00:40:00Z');
  const until = new Date('2026-10-27T08:00:00Z');

  it('come back as they were written', () => {
    expect(parseSpoolChangeDetail(spoolChangeDetail({ at, until }))).toEqual({ at, until });
    expect(parseSpoolChangeDetail(spoolChangeDetail({ at, until: null }))).toEqual({
      at,
      until: null,
    });
  });

  it('are none in anything else', () => {
    for (const detail of [null, undefined, '', 'T1', 'Lost MCU', `${at.toISOString()} T1`]) {
      expect(parseSpoolChangeDetail(detail)).toBeNull();
    }
  });
});
