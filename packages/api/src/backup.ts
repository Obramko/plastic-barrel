/**
 * The backup command: `node packages/api/src/backup.ts backup [--with-key]|restore <archive>`, with
 * `-` for standard output or input. It reads the server's environment (see config.ts) and writes its
 * messages to standard error, so standard output carries only the archive.
 * Design: docs/superpowers/specs/2026-11-08-backup-restore-design.md.
 */
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { systemClock } from '@plastic-barrel/core';
import { backupFarm, type FarmLocation, restoreFarm } from './backup/farm-backup.ts';
import { loadConfig } from './config.ts';

const USAGE = `Usage:
  node packages/api/src/backup.ts backup [--with-key] <archive>   write the farm into a new archive
  node packages/api/src/backup.ts restore <archive>                load an archive into an empty farm
<archive> is a file path, or - for standard output (backup) and standard input (restore), as in
  docker compose run --rm -T app node packages/api/src/backup.ts backup - > farm.tar
--with-key puts PB_SECRET_KEY into the archive: the archive alone then restores the farm on any
  server, and whoever has it can read the printer keys and other secrets. Keep it like a password.`;

async function backup(farm: FarmLocation, archive: string, withKey: boolean): Promise<void> {
  const options = { clock: systemClock, withKey };
  if (archive === '-') {
    await backupFarm(farm, process.stdout, options);
    return;
  }
  if (existsSync(archive)) throw new Error(`${archive} exists already`);
  // Under another name until it is complete, so a broken run leaves nothing that looks like a backup.
  const partial = `${archive}.partial`;
  const out = createWriteStream(partial);
  try {
    await backupFarm(farm, out, options);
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
  const [command, ...rest] = args;
  const withKey = command === 'backup' && rest[0] === '--with-key';
  const [archive, ...extra] = withKey ? rest.slice(1) : rest;
  if (
    (command !== 'backup' && command !== 'restore') ||
    archive === undefined ||
    extra.length > 0
  ) {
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
    await backup(farm, archive, withKey);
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
