/**
 * Putting the files of a restored farm in place (restore over a farm design, section 4). They wait
 * unpacked in `PB_FILES_DIR/tmp/<name>/new/`, on the same volume, so each move is a rename. Whatever
 * stops it, running it again goes on from there.
 */
import { mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** The file in the volume's root that names the farm whose files the volume holds. */
export const VOLUME_MARKER = '.plastic-barrel-volume';
/** What a farm keeps in the folder: the archive replaces these even when it has none of its own. */
const OWN = ['blobs', VOLUME_MARKER];

/** The folder a restore works in, under `tmp/`, which the server empties at each start. */
export function workDir(filesDir: string, name: string): string {
  return join(filesDir, 'tmp', name);
}

/** Where the archive's files are unpacked. */
export function stagedDir(filesDir: string, name: string): string {
  return join(workDir(filesDir, name), 'new');
}

/**
 * Moves the old farm's files out and the unpacked ones in, then deletes the old ones. The rename of
 * `new/` to `placing/` divides the two halves: before it everything in the folder is the old farm's,
 * after it nothing old is left there.
 */
export async function placeFiles(filesDir: string, name: string): Promise<void> {
  const work = workDir(filesDir, name);
  const staged = stagedDir(filesDir, name);
  const placing = join(work, 'placing');
  const old = join(work, 'old');
  const unpacked = await names(staged);
  if (unpacked !== null) {
    await mkdir(old, { recursive: true });
    for (const entry of new Set([...OWN, ...unpacked])) {
      await moveIfThere(join(filesDir, entry), join(old, entry));
    }
    await rename(staged, placing);
  }
  for (const entry of (await names(placing)) ?? []) {
    await rename(join(placing, entry), join(filesDir, entry));
  }
  await sync(filesDir);
  await rm(work, { recursive: true, force: true });
}

/** The names in a folder, or null when there is no such folder. */
async function names(dir: string): Promise<string[] | null> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function moveIfThere(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Makes the renames in a folder survive a power cut. */
async function sync(dir: string): Promise<void> {
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
