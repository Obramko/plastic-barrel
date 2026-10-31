import { describe, expect, it } from 'vitest';
import { brightness255, brightnessPct, levelRgb, rgbColour } from './level.ts';

describe('light levels', () => {
  it('maps 1-100 % to 1-255 and back', () => {
    expect(brightness255(100)).toBe(255);
    expect(brightness255(50)).toBe(128);
    expect(brightness255(1)).toBe(3);
    expect(brightness255(0)).toBe(1);
    expect(brightnessPct(128)).toBe(50);
    expect(brightnessPct(1)).toBe(1);
    expect(brightnessPct(255)).toBe(100);
  });

  it('reads a colour as red, green and blue, white without one', () => {
    expect(levelRgb({ brightnessPct: 100, colour: '#ffcc00' })).toEqual([255, 204, 0]);
    expect(levelRgb({ brightnessPct: 100, colour: null })).toEqual([255, 255, 255]);
    expect(rgbColour([255, 204, 0])).toBe('#ffcc00');
    expect(rgbColour([255, 255, 255])).toBeNull();
  });
});
