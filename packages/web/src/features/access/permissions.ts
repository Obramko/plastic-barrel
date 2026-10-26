import { useLingui } from '@lingui/react/macro';

/** The permissions the core knows (docs/api/permissions.md), in the order the matrix lists them. */
export const PERMISSIONS = [
  'printers.view',
  'printers.operate',
  'printers.manage',
  'clearing.hold',
  'notifications.view',
  'notifications.manage',
  'tokens.own',
  'channels.link',
  'settings.manage',
  'users.manage',
  'roles.manage',
] as const;

/** As strong as the admin role: whoever holds one can give themselves everything else. */
export const RESTRICTED: readonly string[] = ['users.manage', 'roles.manage'];

/** The server refuses to take these from the admin role, so nobody is locked out. */
export const ADMIN_ROLE = 'admin';
export const ADMIN_KEEPS: readonly string[] = ['users.manage', 'roles.manage'];

/** Every known permission first, then any a newer server reports, so none is hidden. */
export function allPermissions(seen: Iterable<string>): string[] {
  const known: string[] = [...PERMISSIONS];
  const extra = [...new Set(seen)].filter((name) => !known.includes(name)).sort();
  return [...known, ...extra];
}

/** A few words on what a permission allows, shown next to its name. */
export function usePermissionHint(): (permission: string) => string | null {
  const { t } = useLingui();
  const hints: Record<string, string> = {
    'printers.view': t`see printers`,
    'printers.operate': t`modes, checks`,
    'printers.manage': t`add, edit, printer keys`,
    'clearing.hold': t`put clearing on hold`,
    'notifications.view': t`read notifications`,
    'notifications.manage': t`delete all notifications`,
    'tokens.own': t`own access tokens`,
    'channels.link': t`chat bots`,
    'settings.manage': t`farm settings`,
    'users.manage': t`users and their roles`,
    'roles.manage': t`roles and permissions`,
  };
  return (permission) => hints[permission] ?? null;
}
