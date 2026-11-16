import { describe, expect, it } from 'vitest';
import type { GcodeEntry, PrinterFileRecord } from './placement.ts';
import { type CleanupInput, keepFreeBytes, mayDelete, pickDeletions } from './storage-cleanup.ts';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const now = new Date('2026-11-15T12:00:00.000Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 3600 * 1000);

function entry(path: string, sizeBytes: number, modifiedAt: Date): GcodeEntry {
  return { path, sizeBytes, modifiedAt };
}

/** A file the manager uploaded and the printer still lists as it left it. */
function own(file: GcodeEntry, overrides: Partial<PrinterFileRecord> = {}): PrinterFileRecord {
  return {
    path: file.path,
    versionId: `version of ${file.path}`,
    plateId: 'wands',
    sha256: 'abc',
    sizeBytes: file.sizeBytes,
    modifiedAt: file.modifiedAt,
    origin: 'uploaded',
    ...overrides,
  };
}

const oldWand = entry('Cat Café/Wand handles x4 v1.gcode', 300 * MiB, daysAgo(30));
const midWand = entry('Cat Café/Wand handles x4 v2.gcode', 300 * MiB, daysAgo(10));
const mouse = entry('Shared/Laser mouse shell v5.gcode', 200 * MiB, daysAgo(5));

function input(overrides: Partial<CleanupInput> = {}): CleanupInput {
  const files = overrides.files ?? [oldWand, midWand, mouse];
  return {
    freeBytes: 100 * MiB,
    targetBytes: 500 * MiB,
    incomingBytes: 0,
    files,
    records: files.map((file) => own(file)),
    recordedAt: new Map(),
    busyPaths: new Set(),
    protectedVersionIds: new Set(),
    protectedUploadIds: new Set(),
    lastStarts: new Map(),
    deleteOthers: false,
    now,
    ...overrides,
  };
}

const paths = (deletions: Array<{ path: string }>) => deletions.map((d) => d.path);

describe('keepFreeBytes', () => {
  it('takes the larger of MiB and percent of the storage', () => {
    expect(keepFreeBytes({ mib: 500, pct: 10 }, 4 * GiB)).toBe(500 * MiB);
    expect(keepFreeBytes({ mib: 500, pct: 10 }, 16 * GiB)).toBe(Math.round(1.6 * GiB));
  });

  it('is 0 when both are 0, whatever the storage', () => {
    expect(keepFreeBytes({ mib: 0, pct: 0 }, 16 * GiB)).toBe(0);
  });

  it('counts only MiB while the storage size is unknown', () => {
    expect(keepFreeBytes({ mib: 0, pct: 20 }, null)).toBe(0);
    expect(keepFreeBytes({ mib: 100, pct: 20 }, null)).toBe(100 * MiB);
  });
});

describe('mayDelete', () => {
  it('takes print files only, and nothing in a hidden folder', () => {
    expect(mayDelete('Cat Café/Wand handles x4 v1.gcode')).toBe(true);
    expect(mayDelete('mouse.g')).toBe(true);
    expect(mayDelete('mouse.GCO')).toBe(true);
    expect(mayDelete('mouse.bgcode')).toBe(true);
    expect(mayDelete('notes.txt')).toBe(false);
    expect(mayDelete('.thumbs/mouse-300x300.png')).toBe(false);
    expect(mayDelete('Cat Café/.hidden/mouse.gcode')).toBe(false);
    expect(mayDelete('../printer.cfg.gcode')).toBe(false);
    expect(mayDelete('a//b.gcode')).toBe(false);
    expect(mayDelete('a\\b.gcode')).toBe(false);
    expect(mayDelete('/abs.gcode')).toBe(false);
    expect(mayDelete('cat\u0007toy.gcode')).toBe(false);
  });
});

describe('pickDeletions', () => {
  it('deletes nothing while the free space reaches the target', () => {
    expect(pickDeletions(input({ freeBytes: 600 * MiB }))).toEqual([]);
  });

  it('deletes nothing with a target of 0, however full the card is', () => {
    expect(pickDeletions(input({ targetBytes: 0, freeBytes: 0, incomingBytes: 50 * MiB }))).toEqual(
      [],
    );
  });

  it('deletes the oldest file first and stops once the target is reached', () => {
    const picked = pickDeletions(input());
    expect(picked).toEqual([
      { path: oldWand.path, sizeBytes: 300 * MiB, whose: 'own', lastUsedAt: oldWand.modifiedAt },
      { path: midWand.path, sizeBytes: 300 * MiB, whose: 'own', lastUsedAt: midWand.modifiedAt },
    ]);
  });

  it('makes room for the incoming file as well as the target', () => {
    expect(paths(pickDeletions(input({ freeBytes: 500 * MiB })))).toEqual([]);
    expect(paths(pickDeletions(input({ freeBytes: 500 * MiB, incomingBytes: 50 * MiB })))).toEqual([
      oldWand.path,
    ]);
  });

  it('keeps the file that prints or is paused and the file of an open run', () => {
    const picked = pickDeletions(input({ busyPaths: new Set([oldWand.path]) }));
    expect(paths(picked)).toEqual([midWand.path, mouse.path]);
  });

  it('keeps the version a reservation or a queued plate needs', () => {
    const picked = pickDeletions(
      input({ protectedVersionIds: new Set([`version of ${oldWand.path}`]) }),
    );
    expect(paths(picked)).toEqual([midWand.path, mouse.path]);
  });

  describe('a one-off file', () => {
    const keychain = entry('One-off/Keychain cat.gcode', 300 * MiB, daysAgo(30));
    const oneOff = (file: GcodeEntry) =>
      own(file, { versionId: null, plateId: null, uploadId: 'keychain-upload' });
    const withOneOff = (overrides: Partial<CleanupInput> = {}) =>
      input({
        freeBytes: 250 * MiB,
        files: [keychain, midWand],
        records: [oneOff(keychain), own(midWand)],
        ...overrides,
      });

    it('is the farm file: it goes as an uploaded file does, oldest first', () => {
      const picked = pickDeletions(withOneOff());
      expect(picked.map((d) => [d.path, d.whose])).toEqual([[keychain.path, 'own']]);
    });

    it('stays while a run of its upload is open', () => {
      const picked = pickDeletions(
        withOneOff({ protectedUploadIds: new Set(['keychain-upload']) }),
      );
      expect(paths(picked)).toEqual([midWand.path]);
    });
  });

  it('keeps a service file', () => {
    const cleared = entry('Plate cleared.gcode', 400 * MiB, daysAgo(60));
    const files = [cleared, oldWand, midWand];
    const records = [
      own(cleared, { versionId: null, plateId: null, serviceAction: 'cleared' }),
      own(oldWand),
      own(midWand),
    ];
    expect(paths(pickDeletions(input({ files, records })))).toEqual([oldWand.path, midWand.path]);
  });

  it('keeps a file used in the last 24 hours', () => {
    const fresh = entry('Cat Café/Wand handles x4 v3.gcode', 900 * MiB, daysAgo(0.5));
    const files = [fresh, mouse];
    expect(paths(pickDeletions(input({ files, freeBytes: 0 })))).toEqual([mouse.path]);
  });

  it('counts a recent start on the path, and when the manager recorded it, as a use', () => {
    const picked = pickDeletions(
      input({
        lastStarts: new Map([[oldWand.path, daysAgo(2)]]),
        recordedAt: new Map([[midWand.path, daysAgo(3)]]),
      }),
    );
    expect(picked.map((d) => [d.path, d.lastUsedAt])).toEqual([
      [mouse.path, mouse.modifiedAt],
      [midWand.path, daysAgo(3)],
    ]);
    const today = pickDeletions(input({ lastStarts: new Map([[oldWand.path, daysAgo(0.1)]]) }));
    expect(paths(today)).toEqual([midWand.path, mouse.path]);
  });

  it('keeps a person’s file unless others’ files may go', () => {
    const persons = entry('scratching post.gcode', 400 * MiB, daysAgo(90));
    const files = [persons, oldWand, midWand];
    const records = [own(oldWand), own(midWand)];
    expect(paths(pickDeletions(input({ files, records })))).toEqual([oldWand.path, midWand.path]);
    expect(pickDeletions(input({ files, records, deleteOthers: true }))).toEqual([
      { path: persons.path, sizeBytes: 400 * MiB, whose: 'others', lastUsedAt: persons.modifiedAt },
    ]);
  });

  it('counts an own file that changed since, an adopted and a bound file as others’', () => {
    const changed = own(oldWand, { sizeBytes: 1 });
    const adopted = own(midWand, { origin: 'adopted' });
    const bound = own(mouse, { origin: 'bound', sha256: '' });
    const records = [changed, adopted, bound];
    expect(pickDeletions(input({ records }))).toEqual([]);
    expect(
      pickDeletions(input({ records, deleteOthers: true })).map((d) => [d.path, d.whose]),
    ).toEqual([
      [oldWand.path, 'others'],
      [midWand.path, 'others'],
    ]);
  });

  it('keeps a reserved version even when the file is an adopted one', () => {
    const adopted = own(oldWand, { origin: 'adopted' });
    const picked = pickDeletions(
      input({
        records: [adopted, own(midWand), own(mouse)],
        protectedVersionIds: new Set([adopted.versionId as string]),
        deleteOthers: true,
      }),
    );
    expect(paths(picked)).toEqual([midWand.path, mouse.path]);
  });

  it('never picks a file that is not a print file or lies in a hidden folder', () => {
    const thumb = entry('.thumbs/wand-300x300.png', 900 * MiB, daysAgo(90));
    const notes = entry('notes.txt', 900 * MiB, daysAgo(90));
    const files = [thumb, notes, mouse];
    const picked = pickDeletions(input({ files, records: [], deleteOthers: true }));
    expect(paths(picked)).toEqual([mouse.path]);
  });

  it('picks every file that may go when they are not enough', () => {
    const picked = pickDeletions(input({ freeBytes: 0, targetBytes: 10 * GiB }));
    expect(paths(picked)).toEqual([oldWand.path, midWand.path, mouse.path]);
  });
});
