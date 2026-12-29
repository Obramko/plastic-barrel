import { describe, expect, it } from 'vitest';
import type { Plate } from '../production/queries.ts';
import {
  groupsOf,
  joined,
  namedParts,
  partName,
  partSet,
  platesToFill,
  profilesByModel,
  projectNames,
  settingsVersions,
} from './plan.ts';

describe('names', () => {
  it('an object loses the extension of its file', () => {
    expect(['handle.stl', 'clip.STEP', 'v1.5'].map(partName)).toEqual(['handle', 'clip', 'v1.5']);
  });

  it('several names make one of a length a file can have', () => {
    expect(joined(['Handle', 'Clip'])).toBe('Handle + Clip');
    const long = ['Handle', ...Array.from({ length: 20 }, (_, at) => `Feather clip ${at}`)];
    expect(joined(long)).toBe('Handle + Feather clip 0 + Feather clip 1 + Feather clip 2 + …');
    expect(joined(['A'.repeat(80), 'Clip'])).toBe(`${'A'.repeat(80)} + …`);
  });

  it('a part has the farm’s name, or the one of its object', () => {
    const parts = [
      { name: 'Handle.stl', copies: 1 },
      { name: 'Clip.stl', copies: 3 },
    ];
    const objects = [{ name: 'Clip.stl', partId: 'clip' }];
    const farm = [{ id: 'clip', name: 'Feather clip' }];
    expect(namedParts(parts, farm, { objects, yields: {} })).toEqual([
      { name: 'Handle', partId: undefined },
      { name: 'Feather clip', partId: 'clip' },
    ]);
  });
});

describe('projectNames', () => {
  const parts = ['Handle', 'Clip', 'Clip'].map((name) => ({ name }));

  it('are the parts’ own until a person types others', () => {
    expect(projectNames(parts, [null, 'Paw clip', null])).toEqual(['Handle', 'Paw clip', 'Clip']);
  });

  it('are told apart by a number no other part has', () => {
    expect(projectNames(parts, [])).toEqual(['Handle', 'Clip', 'Clip 2']);
    expect(projectNames(parts, ['Clip 2', null, null])).toEqual(['Clip 2', 'Clip', 'Clip 3']);
    expect(projectNames(parts, [], [{ name: 'clip 2' }])).toEqual(['Handle', 'Clip', 'Clip 3']);
    // G-code spells both the same.
    expect(projectNames(parts, ['Paw (left)', 'paw left', null])[1]).toBe('paw left 2');
  });

  it('stay as short as the name of a part', () => {
    const long = 'a'.repeat(100);
    const [, , last] = projectNames(parts, [null, long, long]);
    expect(last).toMatch(/^a+ 2$/);
    expect(last?.length).toBeLessThanOrEqual(100);
    const [group] = groupsOf([{ name: long }, { name: 'Clip' }], 'sets', [12, 0]);
    expect(group?.name).toHaveLength(100);
  });
});

describe('groupsOf', () => {
  const parts = [
    { name: 'Handle', partId: 'handle' },
    { name: 'Clip', partId: 'clip' },
    { name: 'Clip 2', partId: 'clip' },
  ];
  const line = (partId: string, quantity: number) => ({ partId, quantity });
  const wand = { name: 'Cat wand', lines: [line('handle', 1), line('clip', 3)] };
  const nameOf = (perSet: number[], products = [wand]) =>
    groupsOf(parts, 'sets', perSet, products).map(({ name }) => name);

  it('one kind of part is counted one by one, however many were on the bed', () => {
    expect(groupsOf([{ name: 'Bracket' }], 'sets', [4])).toEqual([
      { id: 'all', name: 'Bracket', items: [{ part: 0, count: 1 }] },
    ]);
  });

  it('a set holds each part as often as asked and leaves out those with 0', () => {
    expect(groupsOf(parts, 'sets', [1, 3, 0])).toEqual([
      {
        id: 'all',
        name: 'Handle + 3 Clip',
        items: [
          { part: 0, count: 1 },
          { part: 1, count: 3 },
        ],
      },
    ]);
    expect(groupsOf(parts, 'sets', [0, 0, 0])).toEqual([]);
  });

  it('a set of exactly the parts of a product is named after it', () => {
    expect(nameOf([1, 3, 0])).toEqual(['Cat wand']);
    expect(nameOf([1, 1, 2])).toEqual(['Cat wand']);
    expect(nameOf([1, 2, 0])).toEqual(['Handle + 2 Clip']);
    expect(nameOf([0, 3, 0])).toEqual(['3 Clip']);
  });

  it('a set of one of several parts is named like that part on its own', () => {
    expect(nameOf([0, 0, 1])).toEqual(['Clip 2']);
  });

  it('each on its own gives every part a project with a name of its own', () => {
    const groups = groupsOf(parts, 'each', [1, 3, 1]);
    expect(groups.map((group) => group.name)).toEqual(['Handle', 'Clip', 'Clip 2']);
    expect(groups.map((group) => group.items)).toEqual([
      [{ part: 0, count: 1 }],
      [{ part: 1, count: 1 }],
      [{ part: 2, count: 1 }],
    ]);
  });

  it('each on its own leaves out a part with 0, and the names stay', () => {
    const groups = groupsOf(parts, 'each', [0, 0, 4]);
    expect(groups).toEqual([{ id: 'part-2', name: 'Clip 2', items: [{ part: 2, count: 1 }] }]);
    expect(groupsOf(parts, 'each', [0, 0, 0])).toEqual([]);
  });
});

describe('platesToFill', () => {
  const READ = { plate: 1, checked: true };
  let made = 0;
  function plate(
    name: string,
    yields: Record<string, number>,
    day: number,
    { project = READ, ...change }: Record<string, unknown> = {},
  ) {
    made += 1;
    const version = { id: `v${made}`, createdAt: `2026-12-0${day}T10:00:00Z`, yields, project };
    return {
      id: `p${made}`,
      name,
      archived: false,
      service: false,
      versions: [version],
      currentVersionId: version.id,
      ...change,
    } as unknown as Plate;
  }
  const names = (plates: Plate[]) =>
    platesToFill(plates, 'clip').plates.map(({ plate: { name } }) => name);

  it('takes a plate with only the part first, then the newest', () => {
    const plates = [
      plate('Old clips', { clip: 6 }, 1),
      plate('Cat wand', { clip: 3, handle: 1 }, 5),
      plate('Clips', { clip: 1 }, 3),
      plate('Handles', { handle: 4 }, 6),
    ];
    expect(names(plates)).toEqual(['Clips', 'Old clips', 'Cat wand']);
    expect(platesToFill(plates, 'clip').refusal).toBeNull();
  });

  it('leaves out archived and service plates and those without a project to read', () => {
    const clip = { clip: 1 };
    expect(
      names([
        plate('Archived', clip, 1, { archived: true }),
        plate('Service', clip, 1, { service: true }),
        plate('Bare', clip, 1, { project: null }),
        plate('Unmatched', clip, 1, { project: { plate: null, checked: true } }),
      ]),
    ).toEqual([]);
  });

  it('says why there is none', () => {
    const bare = plate('Bare', { clip: 1 }, 1, { project: null });
    const unread = plate('Unread', { clip: 1 }, 1, { project: { plate: null, checked: false } });
    expect(platesToFill([plate('Handles', { handle: 4 }, 1)], 'clip').refusal).toBe('no_plate');
    expect(platesToFill([bare], 'clip').refusal).toBe('no_project');
    expect(platesToFill([bare, unread], 'clip').refusal).toBe('unusable');
  });
});

describe('partSet', () => {
  const parts = [
    { name: 'Handle.stl', copies: 1 },
    { name: 'Clip.stl', copies: 3 },
  ];
  const objects = [
    { name: 'Handle.stl', partId: 'handle' },
    { name: 'Clip.stl', partId: 'clip' },
  ];

  it('is one of the wanted part and none of the others', () => {
    expect(partSet(parts, 'clip', { objects, yields: { handle: 1, clip: 3 } })).toEqual([0, 1]);
  });

  it('is unknown when no object was confirmed as the part', () => {
    expect(partSet(parts, 'clip', { objects: [], yields: { handle: 1, clip: 3 } })).toBeNull();
  });
});

describe('profilesByModel', () => {
  const profile = (id: string, modelId: string) => ({ id, modelId, name: id });
  const models = [
    { id: 'tower', name: 'Cat Tower' },
    { id: 'mittens', name: 'Mittens' },
    { id: 'ginger', name: 'Ginger' },
    { id: 'tom', name: 'Tom 10' },
    { id: 'tim', name: 'Tom 9' },
  ];
  const profiles = [
    profile('Tom 10', 'tom'),
    profile('Tom 9', 'tim'),
    profile('Mittens 0.4', 'mittens'),
    profile('Ginger 0.4', 'ginger'),
    profile('Cat Tower copy', 'tower'),
    profile('Cat Tower 0.6', 'tower'),
    profile('Cat Tower 0.4', 'tower'),
  ];
  const order = (first: string, ready: string[]) =>
    profilesByModel(profiles, models, first, (id) => ready.includes(id)).map((group) =>
      group.map(({ id }) => id),
    );

  it('starts with the model of the source, then those with a project, then the others', () => {
    expect(order('Cat Tower 0.6', ['Cat Tower 0.6', 'Cat Tower copy', 'Mittens 0.4'])).toEqual([
      ['Cat Tower 0.6', 'Cat Tower copy', 'Cat Tower 0.4'],
      ['Mittens 0.4'],
      ['Ginger 0.4'],
      ['Tom 9'],
      ['Tom 10'],
    ]);
  });

  it('one profile with a project is enough for a model to come before the empty ones', () => {
    expect(order('Mittens 0.4', ['Mittens 0.4', 'Cat Tower copy'])[1]).toEqual([
      'Cat Tower copy',
      'Cat Tower 0.4',
      'Cat Tower 0.6',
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
