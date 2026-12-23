import { describe, expect, it } from 'vitest';
import {
  clearsPlate,
  endsRepeats,
  type FileRepeat,
  lastToEnd,
  PassWatch,
  passesLeft,
  passShare,
} from './repeat.ts';

const five: FileRepeat = { passes: 5, from: 0.1, to: 0.9, filamentMm: 1000, inner: [] };

describe('passesLeft', () => {
  it('is what the file still asks for after this pass', () => {
    expect(passesLeft(five, 1)).toBe(4);
    expect(passesLeft(five, 5)).toBe(0);
    expect(passesLeft(five, 6)).toBe(0);
    expect(passesLeft({ ...five, passes: null }, 40)).toBeNull();
  });
});

describe('clearsPlate', () => {
  it('needs both the setting of the plate and a loop in its file', () => {
    expect(clearsPlate({ clearsItself: true }, { repeat: five })).toBe(true);
    expect(clearsPlate({ clearsItself: false }, { repeat: five })).toBe(false);
    expect(clearsPlate({ clearsItself: true }, { repeat: null })).toBe(false);
    expect(clearsPlate({ clearsItself: true }, {})).toBe(false);
  });
});

describe('PassWatch', () => {
  /** A watch that has seen the print stand at `progress`, with `mm` of filament at 10 mm a second. */
  function watching(progress: number, mm = 0, repeat = five): PassWatch {
    const watch = new PassWatch(repeat, { markMm: mm, markS: mm / 10 });
    watch.seen({ progress, filamentMm: mm, printS: mm / 10 });
    return watch;
  }
  const at = (progress: number, filamentMm: number | null = null) => ({
    progress,
    filamentMm,
    printS: filamentMm === null ? null : filamentMm / 10,
  });

  it.each([0.1, 0.13])('sees a pass end when the position falls to %s', (progress) => {
    expect(watching(0.85).seen(at(progress, 1010))).toEqual({
      ended: 1,
      estimated: false,
      markMm: 1010,
      markS: 101,
    });
  });

  it.each([
    [0.5, 0.5],
    [0.5, 0.4999],
    [0.05, 0.2],
    // Klipper puts the position back to the start of the file when it drops a print.
    [0.5, 0],
  ])('sees nothing end from %s to %s', (before, after) => {
    expect(watching(before).seen(at(after, 900))).toBeNull();
  });

  it('tells a loop inside the pass from the end of the pass', () => {
    const pushes = { ...five, inner: [{ from: 0.8, to: 0.85 }] };
    expect(watching(0.84, 0, pushes).seen(at(0.81, 900))).toBeNull();
    expect(watching(0.84, 0, pushes).seen(at(0.12, 1010))).toMatchObject({ ended: 1 });
  });

  describe('after a time without readings', () => {
    /** In the second pass, which has used filament as far as it has come. */
    function away(progress: number): PassWatch {
      const watch = new PassWatch(five, { markMm: 1000, markS: 100 });
      watch.seen(at(progress, 1000 + passShare(five, progress) * 1000));
      watch.gap();
      return watch;
    }

    it('works out the passes it missed from the filament', () => {
      expect(away(0.15).seen(at(0.5, 1500))).toBeNull();
      expect(away(0.4).seen(at(0.3, 3250))).toEqual({
        ended: 2,
        estimated: true,
        markMm: 3000,
        markS: 300,
      });
    });

    it('counts one pass when only the position tells', () => {
      expect(away(0.4).seen(at(0.6))).toBeNull();
      expect(away(0.4).seen(at(0.3))).toMatchObject({ ended: 1, estimated: true });
    });

    it('goes on by the position after the first reading', () => {
      const watch = away(0.4);
      watch.seen(at(0.5, 1500));
      expect(watch.seen(at(0.1, 2010))).toMatchObject({ ended: 1, estimated: false });
    });

    it('starts so for a run it finds after a restart', () => {
      const watch = new PassWatch(five, { markMm: 1000, markS: 100 });
      expect(watch.seen(at(0.5, 1500))).toBeNull();
    });

    it('takes a heavy first layer for no pass', () => {
      const watch = new PassWatch(five, { markMm: 0, markS: 0 });
      // More than half of the filament goes into the first lines of a pass.
      expect(watch.seen(at(0.16, 560))).toBeNull();
      watch.gap();
      expect(watch.seen(at(0.17, 600))).toBeNull();
      watch.gap();
      expect(watch.seen(at(0.16, 1560))).toMatchObject({ ended: 1 });
    });

    it('takes pushes that go on for no pass', () => {
      const watch = watching(0.84, 990, { ...five, inner: [{ from: 0.8, to: 0.85 }] });
      watch.gap();
      expect(watch.seen(at(0.81, 990))).toBeNull();
    });

    it('counts nothing for the same file started again meanwhile', () => {
      const watch = away(0.4);
      // 137.5 s of print time before; a job never goes back in it.
      expect(watch.seen(at(0.2, 125))).toBeNull();
      expect(watch.finish('cancelled', 1375, 4)).toMatchObject({ missed: 0, whole: false });
    });
  });

  describe('when the print ends', () => {
    const away = (mm = 0) => new PassWatch(five, { markMm: mm, markS: mm / 10 });

    it('is whole after a complete print and after the end of the loop', () => {
      const whole = { missed: 0, whole: true, uncounted: false };
      expect(watching(0.95).finish('complete', 3000, 2)).toEqual(whole);
      // Cancelled in the lines after the loop: the pass was done.
      expect(watching(0.95).finish('cancelled', 3000, 2)).toEqual(whole);
      expect(watching(0.5).finish('cancelled', 2500, 2)).toEqual({ ...whole, whole: false });
    });

    it('takes the filament for passes it did not see', () => {
      expect(away().finish('complete', 4010, 4)).toMatchObject({ missed: 3, whole: true });
      expect(away(1000).finish('complete', 1990, 3)).toMatchObject({ missed: 0, whole: true });
      expect(away().finish('cancelled', 2100, 4)).toMatchObject({ missed: 2, whole: false });
      expect(away().finish('cancelled', 2700, 4)).toMatchObject({ missed: 2, whole: false });
    });

    it('never finds more passes than the file has', () => {
      expect(away().finish('complete', 9000, 4)).toMatchObject({ missed: 4, whole: true });
      expect(away().finish('cancelled', 5000, 4)).toMatchObject({ missed: 4, whole: true });
      expect(away().finish('complete', 9000, null)).toMatchObject({ missed: 8 });
    });

    it('counts the pass under way only when no filament tells', () => {
      expect(away().finish('complete', null, 4)).toEqual({
        missed: 0,
        whole: true,
        uncounted: true,
      });
      expect(away().finish('cancelled', null, 4)).toEqual({
        missed: 0,
        whole: false,
        uncounted: true,
      });
    });
  });
});

describe('passShare', () => {
  it('is the share of the loop, from 0 to 1', () => {
    expect(passShare(five, 0.5)).toBeCloseTo(0.5);
    expect(passShare(five, 0.05)).toBe(0);
    expect(passShare(five, 0.95)).toBe(1);
  });
});

describe('endsRepeats', () => {
  const pushes = { ...five, inner: [{ from: 0.8, to: 0.85 }] };

  it.each([
    [0.05, false],
    [0.1, false],
    [0.105, false],
    [0.12, true],
    [0.78, true],
    [0.795, false],
    [0.82, false],
    [0.88, true],
    [0.95, false],
  ])('at %s of the file: %s', (progress, may) => {
    expect(endsRepeats(pushes, progress)).toBe(may);
  });
});

describe('lastToEnd', () => {
  it.each([
    ['the end of the loop', [], 0.9],
    ['the end of the loop after pushes in the middle', [{ from: 0.5, to: 0.6 }], 0.9],
    ['before the pushes that end the pass', [{ from: 0.8, to: 0.899 }], 0.79],
    [
      'before the first of two loops in a row',
      [
        { from: 0.7, to: 0.79 },
        { from: 0.8, to: 0.899 },
      ],
      0.69,
    ],
    ['the end of the loop when the pushes are all of the pass', [{ from: 0.1, to: 0.899 }], 0.9],
  ])('is %s', (_, inner, last) => {
    expect(lastToEnd({ ...five, inner })).toBeCloseTo(last);
  });
});
