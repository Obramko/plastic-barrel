import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { CatalogUnavailableError } from '@plastic-barrel/core';
import type { OrcaFileEntry, OrcaSnapshot, OrcaTransport } from './transport.ts';

/**
 * Reads Orca Slicer's profiles from a local `resources/profiles` folder, such as the one every Orca
 * install has, for farms without internet access (spec 4.12.4). The folder is listed again on every
 * snapshot, so files copied in later are seen.
 */
export function folderTransport(folder: string): OrcaTransport {
  return {
    async snapshot(): Promise<OrcaSnapshot> {
      let entries: Dirent[];
      try {
        entries = await readdir(folder, { recursive: true, withFileTypes: true });
      } catch (error) {
        throw new CatalogUnavailableError(`Cannot read the Orca profiles folder ${folder}`, {
          cause: error,
        });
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
