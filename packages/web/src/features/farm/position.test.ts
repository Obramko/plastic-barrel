import { describe, expect, it } from 'vitest';
import { formatPosition, parsePosition, rowLabel } from './position.ts';

describe('shelf positions', () => {
  it('names rows with letters and columns with numbers from 1', () => {
    expect(formatPosition({ x: 0, y: 0 })).toBe('A1');
    expect(formatPosition({ x: 3, y: 2 })).toBe('C4');
    expect(rowLabel(25)).toBe('Z');
    expect(rowLabel(26)).toBe('AA');
  });

  it('reads a position the way the shelf labels it', () => {
    expect(parsePosition('B3')).toEqual({ x: 2, y: 1 });
    expect(parsePosition(' c12 ')).toEqual({ x: 11, y: 2 });
    expect(parsePosition('AA1')).toEqual({ x: 0, y: 26 });
  });

  it('rejects anything else', () => {
    for (const text of ['', 'B', '3B', 'B0', 'B1000', 'scratching post']) {
      expect(parsePosition(text), text).toBeNull();
    }
  });
});
