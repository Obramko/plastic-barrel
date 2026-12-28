import { describe, expect, it } from 'vitest';
import {
  type ListedPlate,
  materialsOf,
  neededParts,
  plateFolders,
  plateThumbnail,
  printSeconds,
  selectPlates,
} from './plateList.ts';
import type { FilamentProfile, Order, Plate } from './queries.ts';

const CAT = '00000000-0000-4000-8000-0000000000e1';
const KITTEN = '00000000-0000-4000-8000-0000000000e2';
const PLA = 'pla';
const PETG = 'petg';
const MOUSE = 'mouse';
const HANDLE = 'handle';

const profiles = [
  { id: PLA, name: 'Cat PLA', printerProfileId: CAT, material: 'PLA', filamentIds: [] },
  { id: PETG, name: 'Cat PETG', printerProfileId: CAT, material: 'PETG', filamentIds: [] },
] as FilamentProfile[];

type VersionInput = {
  slots?: string[];
  yields?: Record<string, number>;
  durationS?: number | null;
  historyS?: number | null;
  thumbnail?: boolean;
};

function plate(
  name: string,
  options: {
    profile?: string;
    archived?: boolean;
    lastPrintedAt?: string | null;
    versions?: VersionInput[];
    /** The number of the version the server names as current. */
    current?: number;
  } = {},
): Plate {
  const versions = (options.versions ?? [{}]).map((v, i) => ({
    id: `${name}-v${i + 1}`,
    number: i + 1,
    createdAt: '2026-10-20T10:00:00Z',
    durationS: v.durationS ?? null,
    historyS: v.historyS ?? null,
    bedTempC: 60,
    yields: v.yields ?? {},
    slots: (v.slots ?? [PLA]).map((filamentProfileId, slot) => ({
      slot,
      filamentProfileId,
      grams: 10,
      feed: 'tool' as const,
      nozzleC: null,
    })),
    roles: [],
    repeats: null,
    hasFile: true,
    filesDeletedAt: null,
    sentByName: null,
    pauseChanges: [],
    unmapped: [],
    project: null,
    thumbnailUrl:
      v.thumbnail === true ? `/api/plate-versions/${name}-v${i + 1}/files/thumbnail` : null,
  }));
  return {
    id: name,
    name,
    printerProfileId: options.profile ?? CAT,
    requiredTags: [],
    service: false,
    clearsItself: false,
    archived: options.archived ?? false,
    versions,
    currentVersionId: options.current === undefined ? null : `${name}-v${options.current}`,
    lastPrintedAt: options.lastPrintedAt ?? null,
    waitsForFile: false,
  };
}

const names = (plates: readonly ListedPlate[]) => plates.map((p) => p.plate.name);

describe('the plates list', () => {
  it('a plate prints in the time from its finished prints, else the slicer’s, of its newest version', () => {
    expect(printSeconds(plate('a', { versions: [{ durationS: 600, historyS: 500 }] }))).toBe(500);
    expect(printSeconds(plate('a', { versions: [{ historyS: 500 }, { durationS: 700 }] }))).toBe(
      700,
    );
    expect(printSeconds(plate('a'))).toBeNull();
    expect(
      printSeconds(plate('a', { versions: [{ durationS: 600 }, { durationS: 700 }], current: 1 })),
    ).toBe(600);
  });

  it('a plate’s picture is its newest version’s, else the newest one that has one', () => {
    expect(plateThumbnail(plate('a', { versions: [{ thumbnail: true }, {}] }))).toBe(
      '/api/plate-versions/a-v1/files/thumbnail',
    );
    expect(
      plateThumbnail(plate('a', { versions: [{ thumbnail: true }, { thumbnail: true }] })),
    ).toBe('/api/plate-versions/a-v2/files/thumbnail');
    expect(plateThumbnail(plate('a'))).toBeNull();
  });

  it('a plate’s materials come from the slots of its newest version', () => {
    const both = plate('a', { versions: [{ slots: [PLA] }, { slots: [PETG, PLA, PLA] }] });
    expect(materialsOf(both, profiles)).toEqual(['PETG', 'PLA']);
  });

  it('parts still to print add up over the active orders', () => {
    const orders = [
      { state: 'active', demand: { [MOUSE]: 3 } },
      { state: 'active', demand: { [MOUSE]: 2, [HANDLE]: 0 } },
      { state: 'paused', demand: { [HANDLE]: 5 } },
    ] as unknown as Order[];
    expect(neededParts(orders)).toEqual(new Map([[MOUSE, 5]]));
  });

  const catalog = [
    plate('Laser mice', {
      versions: [{ slots: [PLA, PETG], yields: { [MOUSE]: 2 }, durationS: 3000 }],
      lastPrintedAt: '2026-11-10T08:00:00Z',
    }),
    plate('wand handles', {
      versions: [{ yields: { [HANDLE]: 4 }, durationS: 9000 }],
      lastPrintedAt: '2026-11-12T08:00:00Z',
    }),
    plate('Bell balls', { profile: KITTEN, versions: [{ durationS: 1200 }] }),
    plate('Old scratching post', { archived: true }),
  ];
  const base = {
    search: '',
    material: '',
    needed: false,
    archived: false,
    profileId: null,
    sort: { key: 'name', direction: 'asc' },
  } as const;
  const context = { filamentProfiles: profiles, needed: new Map([[MOUSE, 5]]) };

  it('sorts by name, the last print with never printed last, and the print time', () => {
    expect(names(selectPlates(catalog, base, context))).toEqual([
      'Bell balls',
      'Laser mice',
      'wand handles',
    ]);
    expect(
      names(selectPlates(catalog, { ...base, sort: { key: 'name', direction: 'desc' } }, context)),
    ).toEqual(['wand handles', 'Laser mice', 'Bell balls']);
    expect(
      names(
        selectPlates(catalog, { ...base, sort: { key: 'printed', direction: 'desc' } }, context),
      ),
    ).toEqual(['wand handles', 'Laser mice', 'Bell balls']);
    expect(
      names(
        selectPlates(catalog, { ...base, sort: { key: 'printed', direction: 'asc' } }, context),
      ),
    ).toEqual(['Laser mice', 'wand handles', 'Bell balls']);
    expect(
      names(selectPlates(catalog, { ...base, sort: { key: 'time', direction: 'asc' } }, context)),
    ).toEqual(['Bell balls', 'Laser mice', 'wand handles']);
  });

  it('filters by name, material, what orders need, archive and printer profile', () => {
    expect(names(selectPlates(catalog, { ...base, search: 'MICE' }, context))).toEqual([
      'Laser mice',
    ]);
    expect(names(selectPlates(catalog, { ...base, material: 'PETG' }, context))).toEqual([
      'Laser mice',
    ]);
    expect(names(selectPlates(catalog, { ...base, needed: true }, context))).toEqual([
      'Laser mice',
    ]);
    expect(names(selectPlates(catalog, { ...base, archived: true }, context))).toEqual([
      'Old scratching post',
    ]);
    expect(names(selectPlates(catalog, { ...base, profileId: KITTEN }, context))).toEqual([
      'Bell balls',
    ]);
  });

  it('folders are the printer profiles that hold a plate that fits, by name, with up to four pictures', () => {
    const pictured = [
      ...catalog,
      ...['A', 'B', 'C', 'D', 'E'].map((n) =>
        plate(`Cat bell ${n}`, { versions: [{ thumbnail: true }] }),
      ),
    ];
    const listed = selectPlates(pictured, base, context);
    const folders = plateFolders(listed, [
      { id: CAT, name: 'Cat printer 220' },
      { id: KITTEN, name: 'Kitten mini 150' },
      { id: 'empty', name: 'Alley cat 300' },
    ]);
    expect(folders.map((folder) => [folder.name, folder.count])).toEqual([
      ['Cat printer 220', 7],
      ['Kitten mini 150', 1],
    ]);
    expect(folders[0]?.pictures).toEqual(
      ['A', 'B', 'C', 'D'].map((n) => `/api/plate-versions/Cat bell ${n}-v1/files/thumbnail`),
    );
  });
});
