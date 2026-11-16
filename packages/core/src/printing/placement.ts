import type { ServiceAction } from './service-files.ts';

/** A path under a printer's `gcodes` root that `placeFile` has checked; nothing else makes one. */
export type CheckedUploadPath = string & { readonly checked: unique symbol };

/** One file in a printer's `gcodes` root, the path relative to it. */
export interface GcodeEntry {
  path: string;
  sizeBytes: number;
  modifiedAt: Date;
}

/** A file as the printer describes it: what it read from the file, null where it knows nothing. */
export interface GcodeFolderFile extends GcodeEntry {
  estimatedTimeS: number | null;
  slicer: string | null;
  nozzleMm: number | null;
  bedTempC: number | null;
  /** The file's largest thumbnail, as a path under `gcodes`. */
  thumbnailPath: string | null;
}

/** A file the manager put on a printer, or took over from it. */
export interface PrinterFileRecord {
  path: string;
  /** The version the file holds; null once that version is gone. */
  versionId: string | null;
  plateId: string | null;
  sha256: string;
  sizeBytes: number;
  modifiedAt: Date;
  /**
   * `adopted`: a file already on the printer that the manager took over (R16); `bound`: a file a
   * person said is this version (M2c R14), whose bytes the manager never saw, so its `sha256` is empty.
   */
  origin: 'uploaded' | 'adopted' | 'bound';
  /** The action of a service file the manager put there (M2c ruling R9); null or left out for a version's file. */
  serviceAction?: ServiceAction | null;
  /** The one-off upload the file holds (plain printing 6.2); null or left out for any other file. */
  uploadId?: string | null;
}

export type Placement =
  | { kind: 'present'; path: string }
  | { kind: 'upload'; path: CheckedUploadPath; replaces: string | null };

/** Whether the printer still lists a recorded file as the manager left it (M2b spec 3.2). */
export function sameEntry(record: PrinterFileRecord, entry: GcodeEntry | undefined): boolean {
  if (entry === undefined || entry.sizeBytes !== record.sizeBytes) return false;
  const seconds = (at: Date) => Math.floor(at.getTime() / 1000);
  return seconds(entry.modifiedAt) === seconds(record.modifiedAt);
}

/** `path` with text added before its `.gcode`. */
function withSuffix(path: string, suffix: string): string {
  const extension = /\.bgcode$/.test(path) ? '.bgcode' : '.gcode';
  const stem = path.endsWith(extension) ? path.slice(0, -extension.length) : path;
  return `${stem}${suffix}${extension}`;
}

/**
 * Decides where a version's file goes on a printer (M2b spec 3.2, R7). `listing` holds the target
 * folder and the folders of this version's records; `busyPaths` are the files in use.
 */
export function placeFile(input: {
  /** `printerPath(...)` with `.gcode`. */
  wanted: string;
  version: { id: string; plateId: string; number: number; sha256: string };
  templateHasVersion: boolean;
  listing: GcodeEntry[];
  /** Every record on this printer. */
  records: PrinterFileRecord[];
  /** What the printers of this folder print or hold paused, and what they are about to print. */
  busyPaths: ReadonlySet<string>;
}): Placement {
  const { wanted, version, listing, records, busyPaths } = input;
  const entries = new Map(listing.map((entry) => [entry.path, entry]));
  // A bound row only names a file of a person's (M2c R14): the manager never saw its bytes, so it
  // is no copy of its own and is never overwritten. A start uploads its own file.
  const isBound = (candidate: PrinterFileRecord) => candidate.origin === 'bound';
  // The version first, at any path, so a changed template never uploads a file the printer has.
  const ownCopies = records.filter(
    (record) =>
      !isBound(record) &&
      record.versionId === version.id &&
      sameEntry(record, entries.get(record.path)),
  );
  const copy = ownCopies.find((record) => record.origin === 'uploaded') ?? ownCopies[0];
  if (copy !== undefined) return { kind: 'present', path: copy.path };

  const checked = (path: string, replaces: string | null): Placement => ({
    kind: 'upload',
    path: path as CheckedUploadPath,
    replaces,
  });
  const entry = entries.get(wanted);
  if (entry === undefined) return checked(wanted, null);
  const record = records.find((candidate) => candidate.path === wanted);
  const own = record !== undefined && !isBound(record) && sameEntry(record, entry);
  const samePlate = own && record.plateId === version.plateId;
  if (samePlate && !busyPaths.has(wanted)) return checked(wanted, wanted);

  // Rule 4 needs the version only when the template gave none; rule 5 always tries it.
  const versioned = ` v${version.number}`;
  const hash = `-${version.sha256.slice(0, 8)}`;
  const names =
    samePlate && input.templateHasVersion
      ? [withSuffix(wanted, hash)]
      : [withSuffix(wanted, versioned), withSuffix(wanted, `${versioned}${hash}`)];
  const free = names.find((name) => !entries.has(name));
  if (free !== undefined) return checked(free, null);
  for (let n = 2; ; n++) {
    const name = withSuffix(names.at(-1) as string, `-${n}`);
    if (!entries.has(name)) return checked(name, null);
  }
}

/**
 * Decides where a one-off file goes on a printer (plain printing 6.1). The file's own copy, as the
 * printer still lists it, is there already; any file at the wanted name stays, and the new one gets
 * a short hash in its name, then a number if that is taken too. `busyPaths` takes no part: nothing
 * is overwritten.
 */
export function placeOneOffFile(input: {
  /** `oneOffPath(...)`. */
  wanted: string;
  upload: { id: string; sha256: string };
  /** The target folder and the folders of this upload's records. */
  listing: GcodeEntry[];
  records: PrinterFileRecord[];
  busyPaths: ReadonlySet<string>;
}): Placement {
  const { wanted, upload, listing, records } = input;
  const entries = new Map(listing.map((entry) => [entry.path, entry]));
  const copy = records.find(
    (record) =>
      record.uploadId === upload.id &&
      record.origin === 'uploaded' &&
      sameEntry(record, entries.get(record.path)),
  );
  if (copy !== undefined) return { kind: 'present', path: copy.path };
  const checked = (path: string): Placement => ({
    kind: 'upload',
    path: path as CheckedUploadPath,
    replaces: null,
  });
  if (!entries.has(wanted)) return checked(wanted);
  const hashed = withSuffix(wanted, `-${upload.sha256.slice(0, 8)}`);
  if (!entries.has(hashed)) return checked(hashed);
  for (let n = 2; ; n++) {
    const name = withSuffix(hashed, `-${n}`);
    if (!entries.has(name)) return checked(name);
  }
}

/** What to do about a service file at a printer's root (M2c spec 5.1). */
export type ServicePlacement =
  | { kind: 'present' }
  | { kind: 'upload'; path: CheckedUploadPath }
  /** The file is the manager's but a job of it runs now. */
  | { kind: 'busy' }
  /** Another file lies at the name: it is not the manager's and stays. */
  | { kind: 'taken' };

/**
 * Decides whether a service file goes to a printer's root, named `name` (M2c spec 5.1). The manager
 * only replaces a file it recorded as this action's and that is still as it left it; any other
 * file at the name is a person's and stays.
 */
export function placeServiceFile(input: {
  name: string;
  action: ServiceAction;
  /** The SHA-256 of the file the manager wants there. */
  sha256: string;
  /** The files of the printer's root. */
  listing: GcodeEntry[];
  records: PrinterFileRecord[];
  busyPaths: ReadonlySet<string>;
}): ServicePlacement {
  const { name, action, sha256, listing, records, busyPaths } = input;
  const entry = listing.find((candidate) => candidate.path === name);
  const upload: ServicePlacement = { kind: 'upload', path: name as CheckedUploadPath };
  if (entry === undefined) return upload;
  const record = records.find((candidate) => candidate.path === name);
  if (record?.serviceAction !== action || !sameEntry(record, entry)) return { kind: 'taken' };
  if (record.sha256 === sha256) return { kind: 'present' };
  return busyPaths.has(name) ? { kind: 'busy' } : upload;
}
