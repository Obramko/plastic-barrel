import { describe, expect, it } from 'vitest';
import { uploadRate } from './uploadRate.ts';

describe('uploadRate', () => {
  it('uploadRate gives 1.1 MB/s and about 7 s from two reports', () => {
    const rate = uploadRate(
      [
        { sentBytes: 3_900_000, at: 0 },
        { sentBytes: 5_000_000, at: 1000 },
      ],
      12_400_000,
    );
    expect(rate?.bytesPerS).toBe(1_100_000);
    expect(Math.round(rate?.leftS ?? 0)).toBe(7);
  });

  it('gives nothing from one report', () => {
    expect(uploadRate([{ sentBytes: 1, at: 0 }], 10)).toBeNull();
  });

  it('reads only the last 5 s', () => {
    const rate = uploadRate(
      [
        { sentBytes: 0, at: 0 },
        { sentBytes: 9_000_000, at: 6000 },
        { sentBytes: 10_000_000, at: 7000 },
      ],
      12_000_000,
    );
    expect(rate?.bytesPerS).toBe(1_000_000);
  });
});
