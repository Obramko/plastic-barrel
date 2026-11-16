import { describe, expect, it } from 'vitest';
import {
  type GcodeEntry,
  type Placement,
  type PrinterFileRecord,
  placeFile,
  placeOneOffFile,
  sameEntry,
} from './placement.ts';

const SHA = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b';
const WANTED = 'Cat Café/Wand handles x4.gcode';
const version = { id: 'v3', plateId: 'wands', number: 3, sha256: SHA };
const at = new Date('2026-11-05T09:00:00.000Z');

function entry(path: string, sizeBytes = 100, modifiedAt = at): GcodeEntry {
  return { path, sizeBytes, modifiedAt };
}

function record(path: string, overrides: Partial<PrinterFileRecord> = {}): PrinterFileRecord {
  return {
    path,
    versionId: 'v2',
    plateId: 'wands',
    sha256: 'older',
    sizeBytes: 100,
    modifiedAt: at,
    origin: 'uploaded',
    ...overrides,
  };
}

function place(input: {
  listing?: GcodeEntry[];
  records?: PrinterFileRecord[];
  busyPaths?: string[];
  templateHasVersion?: boolean;
}): Placement {
  return placeFile({
    wanted: WANTED,
    version,
    templateHasVersion: input.templateHasVersion ?? false,
    listing: input.listing ?? [],
    records: input.records ?? [],
    busyPaths: new Set(input.busyPaths),
  });
}

describe('placeFile', () => {
  it('nothing at the path uploads there', () => {
    expect(place({})).toEqual({ kind: 'upload', path: WANTED, replaces: null });
  });

  it('this version recorded with the same size and time is present', () => {
    expect(
      place({ listing: [entry(WANTED)], records: [record(WANTED, { versionId: 'v3' })] }),
    ).toEqual({ kind: 'present', path: WANTED });
  });

  it('this version at an old path after a template change is present there', () => {
    const old = 'old/Wand handles x4.gcode';
    expect(place({ listing: [entry(old)], records: [record(old, { versionId: 'v3' })] })).toEqual({
      kind: 'present',
      path: old,
    });
  });

  it('a file bound to the version is a person’s, not an own copy: a start uploads its own', () => {
    const bound = 'Cat Café/Mouse v3.gcode';
    expect(
      place({
        listing: [entry(bound)],
        records: [record(bound, { versionId: 'v3', origin: 'bound', sha256: '' })],
      }),
    ).toEqual({ kind: 'upload', path: WANTED, replaces: null });
  });

  it('a bound file at the wanted path stays: the upload goes beside it', () => {
    expect(
      place({
        listing: [entry(WANTED)],
        records: [record(WANTED, { versionId: 'v3', origin: 'bound', sha256: '' })],
      }),
    ).toEqual({
      kind: 'upload',
      path: 'Cat Café/Wand handles x4 v3.gcode',
      replaces: null,
    });
  });

  it('a record whose file is gone is not present', () => {
    expect(place({ records: [record(WANTED, { versionId: 'v3' })] })).toMatchObject({
      kind: 'upload',
      path: WANTED,
    });
  });

  it('an own older version of the same plate not printing is overwritten', () => {
    expect(place({ listing: [entry(WANTED)], records: [record(WANTED)] })).toEqual({
      kind: 'upload',
      path: WANTED,
      replaces: WANTED,
    });
  });

  it('an own file that is printing gets " v3" beside it', () => {
    expect(
      place({ listing: [entry(WANTED)], records: [record(WANTED)], busyPaths: [WANTED] }),
    ).toEqual({ kind: 'upload', path: 'Cat Café/Wand handles x4 v3.gcode', replaces: null });
  });

  it('an own printing file under a template with a version gets the short hash', () => {
    expect(
      place({
        listing: [entry(WANTED)],
        records: [record(WANTED)],
        busyPaths: [WANTED],
        templateHasVersion: true,
      }),
    ).toMatchObject({ path: 'Cat Café/Wand handles x4-1a2b3c4d.gcode' });
  });

  it('a person\'s file at the path gets " v3", then "-1a2b3c4d"', () => {
    expect(place({ listing: [entry(WANTED)] })).toMatchObject({
      path: 'Cat Café/Wand handles x4 v3.gcode',
    });
    expect(
      place({ listing: [entry(WANTED), entry('Cat Café/Wand handles x4 v3.gcode')] }),
    ).toMatchObject({ path: 'Cat Café/Wand handles x4 v3-1a2b3c4d.gcode' });
  });

  it("an own file whose time changed counts as a person's", () => {
    const later = new Date(at.getTime() + 5000);
    expect(place({ listing: [entry(WANTED, 100, later)], records: [record(WANTED)] })).toEqual({
      kind: 'upload',
      path: 'Cat Café/Wand handles x4 v3.gcode',
      replaces: null,
    });
  });

  it("another plate's file at the transliterated path is not overwritten", () => {
    expect(
      place({ listing: [entry(WANTED)], records: [record(WANTED, { plateId: 'mice' })] }),
    ).toMatchObject({ path: 'Cat Café/Wand handles x4 v3.gcode', replaces: null });
  });

  it('an uploaded copy of the version wins over an adopted file', () => {
    const adopted = 'Wand handles.gcode';
    expect(
      place({
        listing: [entry(adopted), entry(WANTED)],
        records: [
          record(adopted, { versionId: 'v3', origin: 'adopted' }),
          record(WANTED, { versionId: 'v3' }),
        ],
      }),
    ).toEqual({ kind: 'present', path: WANTED });
  });
});

describe('sameEntry', () => {
  it('takes the size and the time to the second', () => {
    expect(sameEntry(record(WANTED), entry(WANTED, 100, new Date(at.getTime() + 400)))).toBe(true);
    expect(sameEntry(record(WANTED), entry(WANTED, 101))).toBe(false);
    expect(sameEntry(record(WANTED), entry(WANTED, 100, new Date(at.getTime() + 1400)))).toBe(
      false,
    );
    expect(sameEntry(record(WANTED), undefined)).toBe(false);
  });
});

describe('placeOneOffFile', () => {
  const upload = { id: 'up1', sha256: SHA };
  const wanted = 'One-off/Keychain cat.gcode';
  const copy = (path: string, overrides: Partial<PrinterFileRecord> = {}) =>
    record(path, { versionId: null, plateId: null, uploadId: 'up1', sha256: SHA, ...overrides });
  const place = (listing: GcodeEntry[], records: PrinterFileRecord[], busy: string[] = []) =>
    placeOneOffFile({ wanted, upload, listing, records, busyPaths: new Set(busy) });

  it('uploads to the wanted path when nothing lies there', () => {
    expect(place([], [])).toEqual({ kind: 'upload', path: wanted, replaces: null });
  });

  it('finds its own copy at any path, as the printer still lists it', () => {
    const moved = 'Elsewhere/Keychain cat.gcode';
    expect(place([entry(moved)], [copy(moved)])).toEqual({ kind: 'present', path: moved });
  });

  it('does not count a copy the printer lists changed', () => {
    const changed = entry(wanted, 999);
    expect(place([changed], [copy(wanted)])).toEqual({
      kind: 'upload',
      path: 'One-off/Keychain cat-1a2b3c4d.gcode',
      replaces: null,
    });
  });

  it('never overwrites a file at the name, the manager own of another upload included', () => {
    const other = copy(wanted, { uploadId: 'up2', sha256: 'f'.repeat(64) });
    expect(place([entry(wanted)], [other])).toEqual({
      kind: 'upload',
      path: 'One-off/Keychain cat-1a2b3c4d.gcode',
      replaces: null,
    });
  });

  it('counts up when the hashed name is taken too', () => {
    const hashed = 'One-off/Keychain cat-1a2b3c4d.gcode';
    expect(place([entry(wanted), entry(hashed)], [])).toEqual({
      kind: 'upload',
      path: 'One-off/Keychain cat-1a2b3c4d-2.gcode',
      replaces: null,
    });
  });
});
