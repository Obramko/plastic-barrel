import { describe, expect, it } from 'vitest';
import { readClockTime } from './clock-time.ts';

describe('readClockTime', () => {
  it('reads the time as hours and minutes', () => {
    expect(readClockTime('18:30')).toBe('18:30');
  });

  it('reads an hour alone', () => {
    expect(readClockTime('18')).toBe('18:00');
    expect(readClockTime('8')).toBe('08:00');
  });

  it('reads the separators a phone’s number keys have', () => {
    expect(readClockTime('18.30')).toBe('18:30');
    expect(readClockTime('18 30')).toBe('18:30');
    expect(readClockTime('18-30')).toBe('18:30');
    expect(readClockTime('18,30')).toBe('18:30');
  });

  it('reads digits without a separator', () => {
    expect(readClockTime('1830')).toBe('18:30');
    expect(readClockTime('830')).toBe('08:30');
  });

  it('leaves spaces around the time out', () => {
    expect(readClockTime(' 9:15 ')).toBe('09:15');
  });

  it('refuses what is no time of day', () => {
    for (const text of ['', '24', '25:00', '18:60', '18:3:0', 'cat', '12345', '-5', '18.3']) {
      expect(readClockTime(text)).toBeNull();
    }
  });
});
