/**
 * The password reset command, for when nobody can sign in:
 * `node packages/api/src/reset-password.ts <username>` prints a one-time link that sets a new
 * password; without a name it lists the farm's admins. It reads the server's environment (see
 * config.ts) and works with the server running or stopped.
 * Design: docs/superpowers/specs/2026-12-22-accounts-design.md, section 4.4.
 */
import { systemClock } from '@plastic-barrel/core';
import {
  AccountRepository,
  createDatabase,
  KioskRepository,
  PasswordResetRepository,
  SettingsRepository,
} from '@plastic-barrel/db';
import { resetCommand } from './auth/reset-command.ts';
import { loadConfig } from './config.ts';
import { PERMISSIONS } from './permissions.ts';

async function main(args: string[]): Promise<number> {
  const [username, ...extra] = args;
  if (extra.length > 0 || username?.startsWith('-')) {
    console.error('Usage: node packages/api/src/reset-password.ts [username]');
    return 2;
  }
  const config = loadConfig(process.env);
  const db = createDatabase(config.databaseUrl);
  try {
    console.log(
      await resetCommand(username, {
        accounts: new AccountRepository(db, () => PERMISSIONS),
        kiosks: new KioskRepository(db),
        settings: new SettingsRepository(db),
        passwordResets: new PasswordResetRepository(db),
        clock: systemClock,
        publicUrl: config.publicUrl,
      }),
    );
  } finally {
    await db.destroy();
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
