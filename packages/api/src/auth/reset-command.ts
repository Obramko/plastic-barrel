import { type Clock, effectiveSettings } from '@plastic-barrel/core';
import type {
  AccountRepository,
  KioskRepository,
  PasswordResetRepository,
  SettingsRepository,
} from '@plastic-barrel/db';
import { HANDED_LINK_MS, makeResetLink } from './password-reset.ts';

/**
 * What the reset command does (accounts spec 4.4): prints a one-time link for the named user, or
 * the admins' names when no name is given. Throws with a message for the person at the shell.
 */
export async function resetCommand(
  username: string | undefined,
  deps: {
    accounts: AccountRepository;
    kiosks: KioskRepository;
    settings: SettingsRepository;
    passwordResets: PasswordResetRepository;
    clock: Clock;
    /** `PB_WEB_URL`, which wins over the setting. */
    publicUrl: string | null;
  },
): Promise<string> {
  if (username === undefined) {
    const admins = (await deps.accounts.listUsers()).filter((user) => user.roles.includes('admin'));
    const names = admins.map(
      (user) => `  ${user.username}${user.blockedAt === null ? '' : ' (blocked)'}`,
    );
    return ['Say whose password to reset. The admins of this farm:', ...names].join('\n');
  }
  const user = await deps.accounts.findUserByUsername(username);
  if (user === null || (await deps.kiosks.findByUser(user.id)) !== null) {
    throw new Error(
      `No user is called ${username}. Run the command without a name for the admins.`,
    );
  }
  if (user.blocked) throw new Error(`${username} is blocked. Another admin can unblock them.`);
  const link = await makeResetLink(deps, user.id, HANDED_LINK_MS);
  const farm = effectiveSettings(await deps.settings.farm(), {});
  const base = (deps.publicUrl ?? farm.publicUrl).replace(/\/+$/, '');
  const intro = `This link sets a new password for ${username}. It works once, for an hour:`;
  return base === ''
    ? `${intro}\n\n  ${link.path}\n\nPut the address you open the farm at in front of it, such as http://192.0.2.10:8080`
    : `${intro}\n\n  ${base}${link.path}`;
}
