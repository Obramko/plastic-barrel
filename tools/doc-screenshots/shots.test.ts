import { describe, expect, it } from 'vitest';
import { selectShots, shotNames, shots } from './shots.ts';

describe('shots', () => {
  it('have unique kebab-case names', () => {
    const names = shotNames();
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('open routes of the web app', () => {
    for (const shot of shots) expect(shot.route).toMatch(/^\//);
  });
});

describe('selectShots', () => {
  it('takes every shot without --only', () => {
    expect(selectShots([])).toEqual(shots);
  });

  it('takes the named shots', () => {
    const [first] = shotNames();
    expect(selectShots([first as string]).map((shot) => shot.name)).toEqual([first]);
  });

  it('refuses an unknown name and lists the known ones', () => {
    expect(() => selectShots(['nope'])).toThrow(/nope/);
    expect(() => selectShots(['nope'])).toThrow(new RegExp(shotNames()[0] as string));
  });
});
