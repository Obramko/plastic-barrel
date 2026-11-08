import { describe, expect, it } from 'vitest';
import { nearestNames } from './plate-names.ts';

const names = ['Wand handles x4', 'Feather clips x12', 'Laser mouse', 'Scratching post base'];

describe('the plates nearest a file name', () => {
  it.each([
    ['mouse_v2.gcode', 'Laser mouse'],
    ['Laser_Mouse-final v3.gcode', 'Laser mouse'],
    ['wand handles.gcode', 'Wand handles x4'],
    ['feather_clips_12.gcode', 'Feather clips x12'],
    ['Cat Café/scratching post.gcode', 'Scratching post base'],
  ])('%s is nearest to %s', (file, expected) => {
    expect(nearestNames(file, names)[0]).toBe(expected);
  });

  it('keeps every name and puts a tie in alphabetical order', () => {
    const ordered = nearestNames('zzz.gcode', ['b plate', 'a plate', 'c plate']);
    expect(ordered).toEqual(['a plate', 'b plate', 'c plate']);
  });

  it('knows no names, and a file with no letters', () => {
    expect(nearestNames('mouse.gcode', [])).toEqual([]);
    expect(nearestNames('123.gcode', ['Laser mouse'])).toEqual(['Laser mouse']);
  });
});
