import { describe, expect, it } from 'vitest';
import { printReadyAt, visitFit } from './visit-fit.ts';

const at = (time: string) => new Date(`2026-11-07T${time}:00Z`);
const visits = [at('16:00'), at('19:00'), at('21:45')];
const tolerance = 15 * 60;

describe('visitFit', () => {
  it('finds the visit that clears a print and the wait before it', () => {
    expect(visitFit(at('15:50'), visits, tolerance)).toEqual({
      visitAt: at('16:00'),
      waitS: 600,
      close: true,
      missedAt: null,
      missedByS: null,
    });
  });

  it('looks past the next visit', () => {
    const fit = visitFit(at('17:20'), visits, tolerance);
    expect(fit?.visitAt).toEqual(at('19:00'));
    expect(fit?.waitS).toBe(6000);
    expect(fit?.close).toBe(false);
  });

  it('says when a print just misses a visit', () => {
    expect(visitFit(at('19:10'), visits, tolerance)).toEqual({
      visitAt: at('21:45'),
      waitS: 9300,
      close: false,
      missedAt: at('19:00'),
      missedByS: 600,
    });
  });

  it('counts a print ready at the visit as caught', () => {
    expect(visitFit(at('16:00'), visits, tolerance)?.waitS).toBe(0);
  });

  it('has no fit past the last planned visit', () => {
    expect(visitFit(at('23:00'), visits, tolerance)).toBeNull();
    expect(visitFit(at('12:00'), [], tolerance)).toBeNull();
  });
});

describe('printReadyAt', () => {
  it('adds the heat-up, the start mesh, the print and the cooling to now', () => {
    const times = { preheatS: 600, startMeshS: 120, durationS: 3600, coolingS: 300 };
    expect(printReadyAt(at('12:00'), times)).toEqual(new Date('2026-11-07T13:17:00Z'));
  });
});
