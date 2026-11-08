/**
 * The backup command: `node packages/api/src/backup.ts backup|restore <archive>`, with `-` for
 * standard output or input. It reads the server's environment (see config.ts) and writes its
 * messages to standard error, so standard output carries only the archive.
 * Design: docs/superpowers/specs/2026-11-08-backup-restore-design.md.
 */
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { systemClock } from '@plastic-barrel/core';
import { BackupRefused, backupFarm, type FarmLocation, restoreFarm } from './backup/farm-backup.ts';
import { loadConfig } from './config.ts';

const USAGE = `Usage:
  node packages/api/src/backup.ts backup <archive>    write the farm into a new archive
  node packages/api/src/backup.ts restore <archive>   load an archive into an empty farm
<archive> is a file path, or - for standard output (backup) and standard input (restore), as in
  docker compose run --rm -T app node packages/api/src/backup.ts backup - > farm.tar`;

async function backup(farm: FarmLocation, archive: string): Promise<void> {
  if (archive === '-') {
    await backupFarm(farm, process.stdout, { clock: systemClock });
    return;
  }
  if (existsSync(archive)) throw new BackupRefused(`${archive} exists already`);
  // Under another name until it is complete, so a broken run leaves nothing that looks like a backup.
  const partial = `${archive}.partial`;
  const out = createWriteStream(partial);
  try {
    await backupFarm(farm, out, { clock: systemClock });
    out.end();
    await finished(out);
    await rename(partial, archive);
  } catch (error) {
    out.destroy();
    await rm(partial, { force: true });
    throw error;
  }
}

async function main(args: string[]): Promise<number> {
  const [command, archive, ...rest] = args;
  if ((command !== 'backup' && command !== 'restore') || archive === undefined || rest.length > 0) {
    console.error(USAGE);
    return 2;
  }
  const config = loadConfig(process.env);
  const farm = {
    databaseUrl: config.databaseUrl,
    secretKey: config.secretKey,
    filesDir: config.filesDir,
  };
  if (command === 'backup') {
    await backup(farm, archive);
    console.error(`Backed up the farm into ${archive === '-' ? 'standard output' : archive}`);
  } else {
    await restoreFarm(farm, archive === '-' ? process.stdin : createReadStream(archive));
    console.error('Restored the farm. Start the server: it runs the newer migrations, if any.');
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
