import type { Labels } from '@plastic-barrel/core';

/**
 * Every permission the core knows (spec 6). Extensions will add their own later.
 *
 * `users.manage` and `roles.manage` are restricted: whoever holds either can give themselves every
 * other permission, so grant them only to people you would make admins. `passwords.reset` is restricted
 * for the same reason: it makes links that set the password of anyone with a linked chat, admins
 * included. `lights.manage` is restricted too, because it chooses the addresses the server calls. See docs/api/permissions.md.
 */
export const PERMISSIONS = [
  'ai.connect',
  'blocks.manage',
  'catalog.manage',
  'catalog.merge',
  'catalog.view',
  'channels.credentials',
  'channels.link',
  'clearing.hold',
  'commands.give',
  'farm.backup',
  'farm.restore',
  'filaments.density',
  'filaments.map',
  'files.confirm',
  'files.distribute',
  'files.upload',
  'kiosks.manage',
  'lights.control',
  'lights.manage',
  'lights.use',
  'locations.manage',
  'logs.manage',
  'notifications.manage',
  'notifications.view',
  'orders.manage',
  'orders.view',
  'passwords.reset',
  'power.manage',
  'presence.manage',
  'presence.report',
  'presence.view',
  'printers.archive',
  'printers.console',
  'printers.control',
  'printers.delete',
  'printers.klipper_config',
  'printers.macros',
  'printers.maintain',
  'printers.manage',
  'printers.measure',
  'printers.operate',
  'printers.view',
  'prints.cancel',
  'prints.dispatch',
  'prints.override',
  'prints.pause',
  'prints.reject',
  'prints.start',
  'questions.ask',
  'queues.manage',
  'queues.rows',
  'queues.view',
  'rejects.view',
  'roles.manage',
  'scheduler.decide',
  'scheduler.mode',
  'settings.manage',
  'system.view',
  'teams.manage',
  'tokens.own',
  'users.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * Whether a kiosk may hold each permission (kiosk design, section 1). A kiosk's permissions are its
 * roles' permissions cut to these, so a new permission must say here whether a screen at the farm may
 * use it. `kiosks.manage` is not one: whoever holds it can connect a screen, and it goes to `admin`.
 */
export const PERMISSION_KIOSK: Readonly<Record<Permission, boolean>> = {
  // Never on a kiosk: it sends what a person sees at the farm to an AI company (MCP design).
  'ai.connect': false,
  'blocks.manage': false,
  'catalog.manage': false,
  'catalog.merge': false,
  'catalog.view': false,
  // Never on a kiosk: it hands out tokens that speak as the farm's chat bot (Google spec 6.4).
  'channels.credentials': false,
  'channels.link': false,
  'clearing.hold': false,
  // Never on a kiosk: a command is a person's word, and nobody signed in stands behind a screen.
  'commands.give': false,
  'farm.backup': false,
  'farm.restore': false,
  'filaments.density': false,
  'filaments.map': false,
  'files.confirm': false,
  'files.distribute': false,
  'files.upload': false,
  'kiosks.manage': false,
  'lights.control': false,
  'lights.manage': false,
  'lights.use': false,
  'locations.manage': false,
  'logs.manage': false,
  'notifications.manage': false,
  'notifications.view': true,
  'orders.manage': false,
  'orders.view': false,
  // Never on a kiosk: it sets anyone's password through their chat (accounts spec 4.2).
  'passwords.reset': false,
  'power.manage': false,
  'presence.manage': false,
  'presence.report': false,
  'presence.view': false,
  'printers.archive': false,
  // Never on a kiosk: a line of G-code may do anything a printer can (console design, rule 1).
  'printers.console': false,
  'printers.control': true,
  'printers.delete': false,
  // Never on a kiosk: own Klipper text can keep a printer from starting (F213 design 7.4).
  'printers.klipper_config': false,
  // Never on a kiosk: a macro may do anything the printer's configuration lets it (spec 10.4).
  'printers.macros': false,
  'printers.maintain': true,
  'printers.manage': false,
  // Never on a kiosk for now: it heats and moves a printer for half an hour (bed level 5.9).
  'printers.measure': false,
  'printers.operate': true,
  'printers.view': true,
  'prints.cancel': true,
  // A screen at the farm wakes nobody at night (notifications plan R7).
  'prints.dispatch': false,
  'prints.override': false,
  'prints.pause': true,
  // The owner's call on clear-to-repair spec 6.2: a worker at the screen can reject and send to repair.
  'prints.reject': true,
  'prints.start': false,
  // Every question may cost the farm money, and nobody signed in stands behind a screen.
  'questions.ask': false,
  'queues.manage': false,
  'queues.rows': false,
  'queues.view': false,
  'rejects.view': false,
  'roles.manage': false,
  // A screen at the farm shows the scheduler's mode and never changes it (scheduler switch spec 4.2).
  'scheduler.mode': false,
  // A screen never decides for the farm (rethink spec 11.6h).
  'scheduler.decide': false,
  'settings.manage': false,
  'system.view': false,
  'teams.manage': false,
  'tokens.own': false,
  'users.manage': false,
};

/** The permissions a touch-screen kiosk may hold. */
export const KIOSK_PERMISSIONS: ReadonlySet<Permission> = new Set(
  PERMISSIONS.filter((permission) => PERMISSION_KIOSK[permission]),
);

/** A display board only looks (kiosk design, section 1): it holds `printers.view` and nothing else. */
export const BOARD_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(['printers.view']);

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
