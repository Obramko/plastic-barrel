import type { AccountRepository } from '@plastic-barrel/db';
import type { Principal } from '../auth/plugin.ts';

/** A person at work through the bot, with their permissions as they are now; null when gone. */
export async function botPerson(
  accounts: Pick<AccountRepository, 'getUser'>,
  userId: string,
): Promise<Principal | null> {
  const user = await accounts.getUser(userId);
  if (user === null) return null;
  return {
    userId,
    username: user.username,
    roles: user.roles,
    permissions: new Set(user.permissions),
    via: 'session',
    actsVia: 'bot',
    tokenName: null,
    tokenId: null,
    sessionHash: null,
    kiosk: null,
  };
}
