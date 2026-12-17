import { describe, expect, it } from 'vitest';
import type { Part } from './model.ts';
import {
  autoRoleMap,
  copyRoleMap,
  currentVersion,
  type PlateVersion,
  printableVersion,
  sameParts,
  unmappedRoles,
  validateVersion,
  versionPrintS,
} from './plates.ts';

const handle: Part = {
  id: 'handle',
  name: 'Handle',
  archived: false,
  imageId: null,
  roles: [{ id: 'handle-colour', name: '', position: 0 }],
};
const mouse: Part = {
  id: 'mouse',
  name: 'Laser mouse',
  archived: false,
  imageId: null,
  roles: [
    { id: 'body', name: 'body', position: 0 },
    { id: 'ears', name: 'ears', position: 1 },
  ],
};
const profiles = [
  { id: 'cat-pla', printerProfileId: 'luna' },
  { id: 'cat-petg', printerProfileId: 'luna' },
  { id: 'other-pla', printerProfileId: 'tiger' },
];

const version = (overrides: Partial<PlateVersion>): PlateVersion => ({
  id: 'v',
  number: 1,
  createdAt: new Date('2026-11-01T10:00:00Z'),
  durationS: 3600,
  bedTempC: 60,
  yields: { handle: 4 },
  slots: [
    { slot: 0, filamentProfileId: 'cat-pla', grams: 40, feed: 'tool' as const, nozzleC: null },
  ],
  roles: [{ partId: 'handle', roleId: 'handle-colour', slot: 0 }],
  hasFile: true,
  ...overrides,
});

describe('role maps', () => {
  it('one slot and one role map themselves', () => {
    expect(
      autoRoleMap(
        [
          {
            slot: 0,
            filamentProfileId: 'cat-pla',
            grams: 40,
            feed: 'tool' as const,
            nozzleC: null,
          },
        ],
        [handle],
      ),
    ).toEqual([{ partId: 'handle', roleId: 'handle-colour', slot: 0 }]);
  });

  it('a laser mouse version with two slots needs the map', () => {
    const slots = [
      { slot: 0, filamentProfileId: 'cat-pla', grams: 20, feed: 'tool' as const, nozzleC: null },
      { slot: 1, filamentProfileId: 'cat-pla', grams: 5, feed: 'tool' as const, nozzleC: null },
    ];
    expect(autoRoleMap(slots, [mouse])).toBeNull();
    expect(
      autoRoleMap(
        [
          {
            slot: 0,
            filamentProfileId: 'cat-pla',
            grams: 20,
            feed: 'tool' as const,
            nozzleC: null,
          },
        ],
        [mouse],
      ),
    ).toBeNull();
  });

  it('a new version copies the map when its slot count is the same', () => {
    const previous = version({
      yields: { mouse: 2 },
      slots: [
        { slot: 0, filamentProfileId: 'cat-pla', grams: 20, feed: 'tool' as const, nozzleC: null },
        { slot: 1, filamentProfileId: 'cat-pla', grams: 5, feed: 'tool' as const, nozzleC: null },
      ],
      roles: [
        { partId: 'mouse', roleId: 'body', slot: 0 },
        { partId: 'mouse', roleId: 'ears', slot: 1 },
      ],
    });
    expect(copyRoleMap(previous, previous.slots, [mouse])).toEqual(previous.roles);
    expect(copyRoleMap(previous, previous.slots.slice(0, 1), [mouse])).toBeNull();
    const earless: Part = { ...mouse, roles: [{ id: 'body', name: 'body', position: 0 }] };
    expect(copyRoleMap(previous, previous.slots, [earless])).toBeNull();
  });
});

describe('validateVersion', () => {
  it('a version that leaves "ears" without a slot is refused role_unmapped', () => {
    const v = version({
      yields: { mouse: 1 },
      roles: [{ partId: 'mouse', roleId: 'body', slot: 0 }],
    });
    expect(validateVersion(v, [mouse], profiles, 'luna', false)).toBe('role_unmapped');
  });

  it('a slot with a profile of another printer profile is refused foreign_profile', () => {
    const v = version({
      slots: [
        {
          slot: 0,
          filamentProfileId: 'other-pla',
          grams: 40,
          feed: 'tool' as const,
          nozzleC: null,
        },
      ],
    });
    expect(validateVersion(v, [handle], profiles, 'luna', false)).toBe('foreign_profile');
  });

  it('refuses a map to a slot the version does not have, and a version that yields nothing', () => {
    const v = version({ roles: [{ partId: 'handle', roleId: 'handle-colour', slot: 3 }] });
    expect(validateVersion(v, [handle], profiles, 'luna', false)).toBe('unknown_slot');
    expect(validateVersion(version({ yields: {} }), [handle], profiles, 'luna', false)).toBe(
      'no_yields',
    );
    expect(validateVersion(version({}), [handle], profiles, 'luna', false)).toBe('ok');
  });

  it('accepts a version with no yields on a service plate and refuses one that yields', () => {
    const none = version({ yields: {}, roles: [] });
    expect(validateVersion(none, [], profiles, 'luna', true)).toBe('ok');
    expect(validateVersion(none, [], profiles, 'luna', false)).toBe('no_yields');
    expect(validateVersion(version({}), [handle], profiles, 'luna', true)).toBe('service_yields');
  });

  it('says which roles a version leaves unmapped after the part gained a colour', () => {
    const v = version({
      yields: { mouse: 1 },
      roles: [{ partId: 'mouse', roleId: 'body', slot: 0 }],
    });
    expect(unmappedRoles(v, [mouse])).toEqual([{ partId: 'mouse', roleId: 'ears' }]);
  });
});

describe('printableVersion', () => {
  it('a version without a file is never printable', () => {
    expect(printableVersion([version({ hasFile: false })])).toBeNull();
    expect(printableVersion([version({ durationS: null })])).toBeNull();
  });

  it('printableVersion takes the newest one with a file', () => {
    const older = version({ id: 'v1', number: 1 });
    const newer = version({ id: 'v2', number: 2 });
    const unsliced = version({ id: 'v3', number: 3, hasFile: false });
    expect(printableVersion([newer, unsliced, older])?.id).toBe('v2');
  });
});

describe('currentVersion', () => {
  const v = (n: number, overrides: Partial<PlateVersion> = {}) =>
    version({ id: `v${n}`, number: n, ...overrides });
  const all = [v(1), v(2), v(3), v(4)];

  it('takes the version a person chose', () => {
    expect(currentVersion({ chosenVersionId: 'v3' }, all)?.id).toBe('v3');
  });

  it('takes the newest printable version when nobody chose one', () => {
    expect(currentVersion({ chosenVersionId: null }, all)?.id).toBe('v4');
  });

  it('falls back when the chosen version is not among the versions', () => {
    expect(currentVersion({ chosenVersionId: 'v9' }, all)?.id).toBe('v4');
  });

  it('falls back when the chosen version cannot print', () => {
    const versions = [v(1), v(2), v(3, { hasFile: false })];
    expect(currentVersion({ chosenVersionId: 'v3' }, versions)?.id).toBe('v2');
  });

  it('is null when nothing can print', () => {
    expect(currentVersion({ chosenVersionId: null }, [v(1, { hasFile: false })])).toBeNull();
  });
});

describe('sameParts', () => {
  it('compares which parts are yielded, not how many', () => {
    expect(sameParts({ yields: { handle: 4 } }, { yields: { handle: 2 } })).toBe(true);
    expect(sameParts({ yields: { handle: 4 } }, { yields: { handle: 4, clip: 2 } })).toBe(false);
    expect(sameParts({ yields: { handle: 4, clip: 0 } }, { yields: { handle: 1 } })).toBe(true);
  });
});

describe('versionPrintS', () => {
  it("takes the print time from finished prints, else the slicer's", () => {
    expect(versionPrintS({ durationS: 9600, historyS: 8300 })).toBe(8300);
    expect(versionPrintS({ durationS: 9600, historyS: null })).toBe(9600);
    expect(versionPrintS({ durationS: 9600 })).toBe(9600);
    expect(versionPrintS({ durationS: null, historyS: 8300 })).toBe(8300);
    expect(versionPrintS({ durationS: null })).toBeNull();
  });
});
