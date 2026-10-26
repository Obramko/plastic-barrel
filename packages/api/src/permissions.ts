/**
 * Every permission the core knows (spec 6). Extensions will add their own later.
 *
 * `users.manage` and `roles.manage` are restricted: whoever holds either can give themselves every
 * other permission, so grant them only to people you would make admins. See docs/api/permissions.md.
 */
export const PERMISSIONS = [
  'channels.link',
  'clearing.hold',
  'notifications.manage',
  'notifications.view',
  'printers.manage',
  'printers.operate',
  'printers.view',
  'roles.manage',
  'settings.manage',
  'tokens.own',
  'users.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}
