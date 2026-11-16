import { type GcodeEntry, type PrinterFileRecord, sameEntry } from './placement.ts';

/** A path under a printer's `gcodes` root that `pickDeletions` chose; nothing else makes one. */
export type CheckedDeletePath = string & { readonly deleteChecked: unique symbol };

const MIB = 1024 * 1024;
/** A file used more recently than this stays, so a file just sent is not deleted again (M2b spec 3.4). */
export const RECENT_USE_MS = 24 * 60 * 60 * 1000;
/** The files keeping space free may delete: print files only. */
const PRINT_FILE = /\.(gcode|g|gco|bgcode)$/i;

/**
 * The free space to keep on a printer in bytes: the larger of `mib` and `pct` of the storage; 0 when
 * both are 0. While the storage size is unknown only `mib` counts.
 */
export function keepFreeBytes(
  keep: { mib: number; pct: number },
  totalBytes: number | null,
): number {
  const byShare = totalBytes === null ? 0 : Math.round((totalBytes * keep.pct) / 100);
  return Math.max(keep.mib * MIB, byShare);
}

/** Whether a path is one keeping space free may delete: a print file, outside hidden folders. */
export function mayDelete(path: string): boolean {
  if (!PRINT_FILE.test(path) || path.includes('\\')) return false;
  return path
    .split('/')
    .every(
      (segment) =>
        segment !== '' &&
        !segment.startsWith('.') &&
        [...segment].every((char) => char.charCodeAt(0) >= 0x20),
    );
}

export interface CleanupInput {
  /** The free space the printer reported for its `gcodes` folder just now. */
  freeBytes: number;
  /** The space to keep free; 0 deletes nothing. */
  targetBytes: number;
  /** The size of a file about to be uploaded, which needs room too; 0 for none. */
  incomingBytes: number;
  /** Every file under `gcodes`, as the printer listed it just now. */
  files: GcodeEntry[];
  /** The manager's records of the folder's files. */
  records: PrinterFileRecord[];
  /** When the manager recorded each file, by path. */
  recordedAt: ReadonlyMap<string, Date>;
  /** Files a printer of the folder prints, holds paused or has an open run on. */
  busyPaths: ReadonlySet<string>;
  /** Versions a reservation or a queued plate of a printer of the folder needs. */
  protectedVersionIds: ReadonlySet<string>;
  /** One-off uploads a run of a printer of the folder has open (plain printing 6.2). */
  protectedUploadIds: ReadonlySet<string>;
  /** When a run on each path last started on a printer of the folder. */
  lastStarts: ReadonlyMap<string, Date>;
  /** Whether files the manager did not put there may go too. */
  deleteOthers: boolean;
  now: Date;
}

export interface Deletion {
  path: CheckedDeletePath;
  sizeBytes: number;
  /** `own`: a file the manager uploaded, as it left it; `others`: any other print file. */
  whose: 'own' | 'others';
  lastUsedAt: Date;
}

/**
 * The files to delete so that the target stays free after the incoming file, oldest last use first
 * (M2b spec 3.4). Every file that may go when they are not enough.
 */
export function pickDeletions(input: CleanupInput): Deletion[] {
  const needed = input.targetBytes + input.incomingBytes - input.freeBytes;
  if (input.targetBytes <= 0 || needed <= 0) return [];
  const records = new Map(input.records.map((record) => [record.path, record]));
  const candidates: Deletion[] = [];
  for (const file of input.files) {
    if (!mayDelete(file.path) || input.busyPaths.has(file.path)) continue;
    const record = records.get(file.path);
    const unchanged = record !== undefined && sameEntry(record, file);
    if (unchanged && record.serviceAction != null) continue;
    if (unchanged && record.versionId !== null && input.protectedVersionIds.has(record.versionId)) {
      continue;
    }
    if (unchanged && record.uploadId != null && input.protectedUploadIds.has(record.uploadId)) {
      continue;
    }
    const whose = unchanged && record.origin === 'uploaded' ? 'own' : 'others';
    if (whose === 'others' && !input.deleteOthers) continue;
    const uses = [
      file.modifiedAt,
      input.recordedAt.get(file.path),
      input.lastStarts.get(file.path),
    ];
    const lastUsedAt = new Date(Math.max(...uses.map((at) => at?.getTime() ?? 0)));
    if (input.now.getTime() - lastUsedAt.getTime() < RECENT_USE_MS) continue;
    candidates.push({
      path: file.path as CheckedDeletePath,
      sizeBytes: file.sizeBytes,
      whose,
      lastUsedAt,
    });
  }
  candidates.sort(
    (a, b) => a.lastUsedAt.getTime() - b.lastUsedAt.getTime() || a.path.localeCompare(b.path),
  );
  const picked: Deletion[] = [];
  let freed = 0;
  for (const candidate of candidates) {
    if (freed >= needed) break;
    picked.push(candidate);
    freed += candidate.sizeBytes;
  }
  return picked;
}
