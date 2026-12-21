import { describe, expect, it } from 'vitest';
import { cutLines, type FactContext, lasting, weight, when } from './common.ts';

const ctx: FactContext = {
  now: new Date('2026-12-22T14:30:00Z'),
  timeZone: 'Europe/Helsinki',
  search: '',
};

describe('the words of facts', () => {
  it('writes a moment as the person reads it, with how far it is', () => {
    expect(when('2026-12-22T16:40:00Z', ctx)).toBe('today 18:40 (in 2 h 10 min)');
    expect(when('2026-12-23T05:05:00Z', ctx)).toBe('tomorrow 07:05 (in 14 h 35 min)');
    expect(when('2026-12-21T22:30:00Z', ctx)).toBe('today 00:30 (16 h ago)');
    expect(when('2026-12-21T14:00:00Z', ctx)).toBe('yesterday 16:00 (24 h 30 min ago)');
    expect(when('2026-12-25T14:30:00Z', ctx)).toBe('Fri 25 Dec 16:30 (in 3 days)');
  });

  it('writes durations and weights', () => {
    expect(lasting(45 * 60_000)).toBe('45 min');
    expect(weight(639.6)).toBe('640 g');
    expect(weight(3400)).toBe('3.4 kg (3400 g)');
  });
});

describe('cutLines', () => {
  const lines = Array.from({ length: 50 }, (_, i) => `spool ${i} ${i === 49 ? 'чорний' : 'білий'}`);

  it('keeps everything that fits, in order', () => {
    expect(cutLines(['Total: 50'], lines, 'чорного')).toBe(['Total: 50', ...lines].join('\n'));
  });

  it('keeps the head and the wanted lines, and says how many are left out', () => {
    const text = cutLines(['Total: 50'], lines, 'чорного', 200);
    const kept = text.split('\n');
    expect(text.length).toBeLessThanOrEqual(200);
    expect(kept.slice(0, 2)).toEqual(['Total: 50', 'spool 49 чорний']);
    expect(kept.at(-1)).toBe(`(and ${50 - (kept.length - 2)} more that are not listed)`);
  });
});
