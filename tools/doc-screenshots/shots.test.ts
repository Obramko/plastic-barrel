import { describe, expect, it } from 'vitest';
import { selectShots, sharesFarm, shotNames, shots } from './shots.ts';

describe('shots', () => {
  it('have unique kebab-case names', () => {
    const names = shotNames();
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('open routes of the web app', () => {
    for (const shot of shots) expect(shot.route).toMatch(/^\//);
  });

  it('show a kiosk on a tablet, as it hangs by the printers', () => {
    const kiosk = shots.filter((shot) => shot.as === 'kiosk');
    expect(kiosk.length).toBeGreaterThan(0);
    for (const shot of kiosk) expect(shot.viewport).toBe('tablet');
  });

  it('show daily work on a phone, as an operator sees it', () => {
    const daily = shots.filter((shot) => shot.as === 'operator');
    expect(daily.length).toBeGreaterThan(0);
    for (const shot of daily) expect(shot.viewport).toBe('phone');
  });
});

describe('sharesFarm', () => {
  it('keeps a shot that changes the farm on a farm of its own', () => {
    expect(sharesFarm({ name: 'a', route: '/', viewport: 'phone' })).toBe(true);
    expect(sharesFarm({ name: 'a', route: '/', viewport: 'phone', setUp: async () => {} })).toBe(
      false,
    );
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
