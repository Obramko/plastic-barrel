import { describe, expect, it } from 'vitest';
import type { Plate } from '../production/queries.ts';
import {
  baseName,
  bedsOf,
  type Found,
  fileName,
  groupsOf,
  leftOut,
  MOST,
  missing,
  NOTHING,
  partName,
  settingsVersions,
} from './plan.ts';

describe('names', () => {
  it('a plate name loses the count at its end', () => {
    expect(
      ['Bracket', 'Bracket ×4', 'Bracket x4', 'Bracket_x 12', 'Кутник х4'].map(baseName),
    ).toEqual(['Bracket', 'Bracket', 'Bracket', 'Bracket', 'Кутник']);
    expect(baseName('x4')).toBe('x4');
    expect(baseName('Cat box 4')).toBe('Cat box 4');
  });

  it('an object loses the extension of its file', () => {
    expect(['handle.stl', 'clip.STEP', 'v1.5'].map(partName)).toEqual(['handle', 'clip', 'v1.5']);
  });

  it('a file name has no characters a file system refuses', () => {
    expect(fileName(['Cat: wand/ball', 'Cat Tower 0.4'], '3mf')).toBe(
      'Cat wand ball Cat Tower 0.4.3mf',
    );
  });
});

describe('groupsOf', () => {
  const parts = [{ name: 'Handle.stl' }, { name: 'Clip' }, { name: 'Clip' }];

  it('one kind of part is counted one by one, however many were on the bed', () => {
    expect(groupsOf('Bracket', [{ name: 'Bracket' }], 'sets', [4])).toEqual([
      { id: 'all', name: 'Bracket', items: [{ part: 0, count: 1 }] },
    ]);
  });

  it('a set holds each part as often as asked and leaves out those with 0', () => {
    expect(groupsOf('Wand', parts, 'sets', [1, 3, 0])).toEqual([
      {
        id: 'all',
        name: 'Wand',
        items: [
          { part: 0, count: 1 },
          { part: 1, count: 3 },
        ],
      },
    ]);
    expect(groupsOf('Wand', parts, 'sets', [0, 0, 0])).toEqual([]);
  });

  it('each on its own gives every part a project with a name of its own', () => {
    const groups = groupsOf('Wand', parts, 'each', [1, 3, 1]);
    expect(groups.map((group) => group.name)).toEqual(['Wand Handle', 'Wand Clip', 'Wand Clip 2']);
    expect(groups.map((group) => group.items)).toEqual([
      [{ part: 0, count: 1 }],
      [{ part: 1, count: 1 }],
      [{ part: 2, count: 1 }],
    ]);
  });
});

describe('settingsVersions', () => {
  const version = (id: string, createdAt: string, project: object | null) => ({
    id,
    createdAt,
    project,
  });
  const plates = [
    {
      name: 'Bracket',
      printerProfileId: 'tower',
      archived: false,
      versions: [
        version('b1', '2026-12-01T10:00:00Z', { plate: 1, checked: true }),
        version('b2', '2026-12-20T10:00:00Z', null),
        version('b3', '2026-12-21T10:00:00Z', { plate: null, checked: false }),
      ],
    },
    {
      name: 'Laser mouse',
      printerProfileId: 'tower',
      archived: false,
      versions: [version('m1', '2026-12-10T10:00:00Z', { plate: null, checked: true })],
    },
    {
      name: 'Old',
      printerProfileId: 'tower',
      archived: true,
      versions: [version('o1', '2026-12-27T10:00:00Z', { plate: 1, checked: true })],
    },
    {
      name: 'Other',
      printerProfileId: 'mittens',
      archived: false,
      versions: [version('x1', '2026-12-27T10:00:00Z', { plate: 1, checked: true })],
    },
  ] as unknown as Plate[];

  it('gives the profile’s versions with a readable project, newest first', () => {
    const ids = (source: string) =>
      settingsVersions(plates, 'tower', source).map((entry) => entry.version.id);
    expect(ids('b1')).toEqual(['m1', 'b1']);
    // The source stays even when its plate is archived.
    expect(ids('o1')).toEqual(['o1', 'm1', 'b1']);
  });
});

describe('what is missing', () => {
  const found = (counts: number[], aimed: number): Found => ({
    beds: new Map(counts.map((count) => [count, []])),
    most: Math.max(0, ...counts),
    aimed,
  });

  it('everything at the start', () => {
    expect(missing(NOTHING, { counts: [1, 5], most: true })).toEqual({
      counts: [1, 5],
      upTo: MOST,
    });
    expect(missing(NOTHING, { counts: [1, 5], most: false })).toEqual({ counts: [1, 5], upTo: 5 });
    expect(missing(NOTHING, { counts: [], most: false })).toBeNull();
  });

  it('nothing once the search ended, though 20 did not fit', () => {
    const wanted = { counts: [1, 5, 20], most: true };
    expect(missing(found([1, 5, 14], MOST), wanted)).toBeNull();
    expect(leftOut(found([1, 5, 14], MOST), wanted)).toEqual([20]);
    expect(leftOut(found([1, 5], 0), wanted)).toEqual([]);
  });

  it('a count added below the largest needs a bed but no climb', () => {
    expect(missing(found([1, 5, 14], MOST), { counts: [1, 5, 7], most: true })).toEqual({
      counts: [7],
      upTo: 0,
    });
  });

  it('a count above the last aim, and the largest ticked later, need a climb', () => {
    expect(missing(found([1, 5], 5), { counts: [1, 5, 8], most: false })).toEqual({
      counts: [8],
      upTo: 8,
    });
    expect(missing(found([1, 5], 5), { counts: [1, 5], most: true })).toEqual({
      counts: [],
      upTo: MOST,
    });
  });

  it('a count equal to the largest gives one bed', () => {
    expect(bedsOf(found([1, 5, 10, 14], MOST), { counts: [10, 1, 14, 20], most: true })).toEqual([
      1, 10, 14,
    ]);
    expect(bedsOf(found([1, 5, 14], MOST), { counts: [1, 5], most: false })).toEqual([1, 5]);
  });
});
