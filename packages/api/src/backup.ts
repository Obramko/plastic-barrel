/**
 * The backup command: `node packages/api/src/backup.ts backup|restore [options] <archive>`, with `-`
 * for standard output or input. It reads the server's environment (see config.ts) and writes its
 * messages to standard error, so standard output carries only the archive.
 * Design: docs/superpowers/specs/2026-11-08-backup-restore-design.md and, for a farm that holds data,
 * 2026-12-23-restore-over-farm-design.md.
 */
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { systemClock } from '@plastic-barrel/core';
import type { MissingSecret } from '@plastic-barrel/db';
import {
  BackupRefused,
  backupFarm,
  backupToFile,
  type FarmLocation,
  type RestoreStep,
  restoreFarm,
} from './backup/farm-backup.ts';
import { loadConfig } from './config.ts';

const USAGE = `Usage:
  node packages/api/src/backup.ts backup [--with-key] <archive>   write the farm into a new archive
  node packages/api/src/backup.ts restore [options] <archive>      load an archive into the farm
<archive> is a file path, or - for standard output (backup) and standard input (restore), as in
  docker compose run --rm -T app node packages/api/src/backup.ts backup - > farm.tar
--with-key puts PB_SECRET_KEY into the archive: the archive alone then restores the farm on any
  server, and whoever has it can read the printer keys and other secrets. Keep it like a password.
Options of restore, for a farm that holds data; without them only an empty farm takes an archive:
  --replace          delete this farm and put the archive's in its place
  --copy-to <path>   first write an archive of this farm there; --replace needs it
  --while-printing   replace it even though something prints
Option of restore, for any farm:
  --without-secrets  the archive's PB_SECRET_KEY is lost: clear the printer keys and other secrets
                     nobody can read any more, and list them`;

/** Arguments the command does not take. */
class UsageError extends Error {}

/** What the command says as a restore goes on; the other steps take no time. */
const STEPS: Partial<Record<RestoreStep, string>> = {
  unpacked: 'Read the archive.',
  verified: 'Wrote the copy of this farm and read it back.',
};

function parse(args: string[]) {
  const [command, ...rest] = args;
  const string = { type: 'string' } as const;
  const boolean = { type: 'boolean', default: false } as const;
  try {
    if (command === 'backup') {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { 'with-key': boolean },
        allowPositionals: true,
      });
      return { command, archive: only(positionals), withKey: values['with-key'] } as const;
    }
    if (command === 'restore') {
      const { values, positionals } = parseArgs({
        args: rest,
        options: {
          replace: boolean,
          'copy-to': string,
          'while-printing': boolean,
          'without-secrets': boolean,
        },
        allowPositionals: true,
      });
      if (!values.replace && (values['copy-to'] !== undefined || values['while-printing'])) {
        throw new UsageError('--copy-to and --while-printing go with --replace');
      }
      return {
        command,
        archive: only(positionals),
        replace: values.replace,
        copyTo: values['copy-to'] ?? null,
        whilePrinting: values['while-printing'],
        withoutSecrets: values['without-secrets'],
      } as const;
    }
  } catch (error) {
    // `parseArgs` throws a TypeError that names the option.
    throw error instanceof TypeError ? new UsageError(error.message) : error;
  }
  throw new UsageError('Say backup or restore');
}

function only(positionals: string[]): string {
  const [archive, ...extra] = positionals;
  if (archive === undefined || extra.length > 0) throw new UsageError('Name one archive');
  return archive;
}

const FARM_SECRETS: Record<string, string> = {
  github_token: 'the GitHub token',
  spoolman_password: 'the Spoolman password',
  google_client_secret: 'the Google client secret',
  google_service_account_key: 'the key of the Google service account',
};

function missingText({ kind, id, name }: MissingSecret): string {
  if (kind === 'printer') return `the API key of the printer ${name}`;
  if (kind === 'ai_connection') return `the key of the AI connection ${name}`;
  return FARM_SECRETS[id] ?? id;
}

async function main(args: string[]): Promise<void> {
  const asked = parse(args);
  const config = loadConfig(process.env);
  const farm: FarmLocation = {
    databaseUrl: config.databaseUrl,
    secretKey: config.secretKey,
    filesDir: config.filesDir,
  };
  const { archive } = asked;
  if (asked.command === 'backup') {
    const options = { clock: systemClock, withKey: asked.withKey };
    if (archive === '-') await backupFarm(farm, process.stdout, options);
    else await backupToFile(farm, archive, options);
    console.error(`Backed up the farm into ${archive === '-' ? 'standard output' : archive}`);
    return;
  }
  const { copyTo, whilePrinting } = asked;
  const { replaced, missing } = await restoreFarm(
    farm,
    archive === '-' ? process.stdin : createReadStream(archive),
    {
      ...(asked.replace ? { replace: { copyTo, whilePrinting, clock: systemClock } } : {}),
      withoutSecrets: asked.withoutSecrets,
      onStep: (step) => {
        const text = STEPS[step];
        if (text !== undefined) console.error(text);
      },
    },
  );
  console.error('Restored the farm. Start the server: it runs the newer migrations, if any.');
  console.error('Every printer needs a check then, since the farm remembers an earlier moment.');
  if (missing.length > 0) {
    console.error('These secrets were lost with the key. Enter them again in the web app:');
    for (const secret of missing) console.error(`  ${missingText(secret)}`);
    console.error('Farm settings > System > Backup keeps this list.');
  }
  if (!replaced) return;
  console.error(
    'Auto starts are off: the queues hold plates that were printed since the archive was made.',
  );
  console.error(`The farm that was here is in ${copyTo}, without the encryption key: keep .env.`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  const usage = error instanceof UsageError;
  console.error(error instanceof Error ? error.message : error);
  if (error instanceof BackupRefused && error.code === 'secret_key_needed') {
    console.error('For a restore without the secrets, add: --without-secrets');
  }
  if (usage) console.error(USAGE);
  process.exitCode = usage ? 2 : 1;
}
