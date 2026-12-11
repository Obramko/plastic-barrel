import { describe, expect, it } from 'vitest';
import { savedFileSort, sortFiles } from './fileSort.ts';

const file = (name: string, modifiedAt: string, estimatedTimeS: number | null) => ({
  name,
  modifiedAt,
  estimatedTimeS,
});

const FILES = [
  file('mouse 10.gcode', '2026-12-01T10:00:00.000Z', 1800),
  file('Bell.gcode', '2026-12-09T08:00:00.000Z', null),
  file('mouse 9.gcode', '2026-12-05T10:00:00.000Z', 7200),
  file('apron.gcode', '2026-12-05T10:00:00.000Z', 7200),
];

const names = (files: { name: string }[]) => files.map((one) => one.name);

describe('sortFiles', () => {
  it('newest puts the latest change first, a tie by name', () => {
    expect(names(sortFiles(FILES, 'newest', 'en'))).toEqual([
      'Bell.gcode',
      'apron.gcode',
      'mouse 9.gcode',
      'mouse 10.gcode',
    ]);
  });

  it('name sorts A to Z, ignoring case and counting numbers as numbers', () => {
    expect(names(sortFiles(FILES, 'name', 'en'))).toEqual([
      'apron.gcode',
      'Bell.gcode',
      'mouse 9.gcode',
      'mouse 10.gcode',
    ]);
  });

  it('print time puts the longest first and a file without a time last', () => {
    expect(names(sortFiles(FILES, 'time', 'en'))).toEqual([
      'apron.gcode',
      'mouse 9.gcode',
      'mouse 10.gcode',
      'Bell.gcode',
    ]);
  });

  it('leaves the list it was given as it was', () => {
    const copy = [...FILES];
    sortFiles(FILES, 'name', 'en');
    expect(FILES).toEqual(copy);
  });
});

describe('savedFileSort', () => {
  it('reads a stored order and falls back to newest', () => {
    expect(savedFileSort('name')).toBe('name');
    expect(savedFileSort('time')).toBe('time');
    expect(savedFileSort(null)).toBe('newest');
    expect(savedFileSort('size')).toBe('newest');
  });
});
