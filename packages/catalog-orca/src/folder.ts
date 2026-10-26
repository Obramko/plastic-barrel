import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { CatalogUnavailableError, type Clock } from '@plastic-barrel/core';
import type { OrcaFileEntry, OrcaSnapshot, OrcaTransport } from './transport.ts';

export interface FolderTransportOptions {
  clock: Clock;
  /** How long one listing of the folder is used before it is listed again; 5 s. */
  listingTtlMs?: number;
}

/**
 * Reads Orca Slicer's profiles from a local `resources/profiles` folder, such as the one every Orca
 * install has, for farms without internet access (spec 4.12.4). One listing serves the snapshots of
 * a few seconds, such as a page asking for many cover pictures; after that the folder is listed
 * again, so files copied in later are seen.
 */
export function folderTransport(folder: string, options: FolderTransportOptions): OrcaTransport {
  const listingTtlMs = options.listingTtlMs ?? 5_000;
  let latest: { at: number; snapshot: Promise<OrcaSnapshot> } | null = null;

  async function list(): Promise<OrcaSnapshot> {
    let entries: Dirent[];
    try {
      entries = await readdir(folder, { recursive: true, withFileTypes: true });
    } catch (error) {
      // The message reaches API answers; the cause, with the folder's path, the server's log.
      throw new CatalogUnavailableError('Cannot read the Orca profiles folder', { cause: error });
    }
    const files = new Map<string, OrcaFileEntry>();
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/');
      files.set(path, { sha: null });
    }
    return {
      release: {
        name: 'OrcaSlicer',
        label: 'local folder',
        commit: null,
        url: null,
        license: 'AGPL-3.0',
      },
      files,
    };
  }

  return {
    snapshot() {
      const now = options.clock.now().getTime();
      if (latest === null || now - latest.at >= listingTtlMs) {
        const snapshot = list();
        const entry = { at: now, snapshot };
        latest = entry;
        snapshot.catch(() => {
          if (latest === entry) latest = null;
        });
      }
      return latest.snapshot;
    },

    async read(snapshot, path) {
      // Only files the listing found, so a crafted path cannot leave the folder.
      if (!snapshot.files.has(path)) {
        throw new CatalogUnavailableError(`The profiles folder has no file ${path}`);
      }
      try {
        return new Uint8Array(await readFile(join(folder, ...path.split('/'))));
      } catch (error) {
        throw new CatalogUnavailableError(`Cannot read ${path} from the profiles folder`, {
          cause: error,
        });
      }
    },

    fileUrl() {
      return null;
    },
  };
}
