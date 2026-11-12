import type { Labels } from '@plastic-barrel/core';

/**
 * Every permission the core knows (spec 6). Extensions will add their own later.
 *
 * `users.manage` and `roles.manage` are restricted: whoever holds either can give themselves every
 * other permission, so grant them only to people you would make admins. `lights.manage` is restricted
 * too, because it chooses the addresses the server calls. See docs/api/permissions.md.
 */
export const PERMISSIONS = [
  'batches.close',
  'blocks.manage',
  'catalog.manage',
  'catalog.view',
  'channels.link',
  'clearing.hold',
  'filaments.density',
  'filaments.map',
  'files.confirm',
  'files.distribute',
  'files.upload',
  'lights.control',
  'lights.manage',
  'lights.use',
  'locations.manage',
  'notifications.manage',
  'notifications.view',
  'orders.manage',
  'orders.view',
  'power.manage',
  'presence.manage',
  'presence.view',
  'printers.archive',
  'printers.delete',
  'printers.manage',
  'printers.operate',
  'printers.view',
  'prints.override',
  'prints.reject',
  'prints.start',
  'queues.manage',
  'queues.view',
  'rejects.view',
  'roles.manage',
  'settings.manage',
  'slicer.keys',
  'stock.adjust',
  'stock.view',
  'tokens.own',
  'users.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** A permission with the texts that explain it. The core's permissions have empty texts (spec 4). */
export interface PermissionInfo {
  name: string;
  labels: Labels;
  hints: Labels;
}

export interface PermissionRegistry {
  /** Adds a permission. Throws when the name is already present, core names included. */
  declare(info: PermissionInfo): void;
  /** Every permission, core and declared, sorted by name. */
  list(): PermissionInfo[];
}

/** Keeps the core permissions and the ones declared on top of them (spec 6.2). */
export function createPermissionRegistry(core: readonly string[]): PermissionRegistry {
  const entries = new Map<string, PermissionInfo>();
  for (const name of core) entries.set(name, { name, labels: {}, hints: {} });
  return {
    declare(info) {
      if (entries.has(info.name)) throw new Error(`Permission ${info.name} is already present`);
      entries.set(info.name, info);
    },
    list() {
      return [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
  };
}
