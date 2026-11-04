import { describe, expect, it } from 'vitest';
import { deltaE2000, deltaE2000Lab, parseHex } from './colour.ts';

describe('deltaE2000Lab', () => {
  // Pairs from the test data of Sharma, Wu and Dalal (2005), table 1: L*, a*, b* and ΔE00.
  it.each([
    [1, [50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [2, [50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
    [7, [50, 0, 0], [50, -1, 2], 2.3669],
    [17, [50, 2.5, 0], [73, 25, -18], 27.1492],
    [19, [50, 2.5, 0], [50, 3.1736, 0.5854], 1.0],
    [25, [60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  ] as const)('pair %i of the published table', (_, a, b, expected) => {
    expect(deltaE2000Lab(a, b)).toBeCloseTo(expected, 4);
    expect(deltaE2000Lab(b, a)).toBeCloseTo(expected, 4);
  });
});

describe('deltaE2000', () => {
  it('black is 0 from itself', () => {
    expect(deltaE2000('#000000', '#000000')).toBe(0);
  });

  it('#000000 against #111111 is under 5', () => {
    expect(deltaE2000('#000000', '#111111')).toBeLessThan(5);
  });

  it('#000000 against #0000ff is over 30', () => {
    expect(deltaE2000('#000000', '#0000ff')).toBeGreaterThan(30);
  });
});

describe('parseHex', () => {
  it('parseHex lowercases and expands #abc', () => {
    expect(parseHex('#ABC')).toBe('#aabbcc');
    expect(parseHex('FF00aa')).toBe('#ff00aa');
    expect(parseHex('#1A2b3C')).toBe('#1a2b3c');
    expect(parseHex(' #000000 ')).toBe('#000000');
  });

  it('parseHex refuses "black"', () => {
    expect(parseHex('black')).toBeNull();
    expect(parseHex('')).toBeNull();
    expect(parseHex('#12345')).toBeNull();
    expect(parseHex('abc')).toBeNull();
  });
});
