import type { Language } from './settings.ts';

/** Display texts by language; a language may be missing or empty, which means "use the default". */
export type Labels = Partial<Record<Language, string>>;

/**
 * A built-in role kept in the code (built-in roles design, section 2). Its machine name is the role's
 * identity and never changes. Adding a language means adding its labels here.
 */
export interface BuiltinRole {
  /** The machine name, the primary key of the role. */
  name: string;
  /** True only for `admin`. A kiosk can never hold such a role. */
  isAdmin: boolean;
  /** The default label in every supported language. */
  labels: Record<Language, string>;
  /**
   * The default permissions, the full list for the current version. The code ignores it for the admin
   * role, which can do everything.
   */
  permissions: readonly string[];
}

/**
 * The built-in roles, from the strongest to the weakest; the roles page lists them in this order. A
 * role is built-in when its machine name is listed here. A later feature that
 * wants a built-in role adds an entry; it needs no migration of its own.
 */
export const BUILTIN_ROLES: readonly BuiltinRole[] = [
  {
    name: 'admin',
    isAdmin: true,
    labels: { en: 'Admin', uk: 'Адміністратор' },
    permissions: [],
  },
  {
    // Runs production and sets up printers, not the server (roles matrix design): everything an
    // operator holds, plus orders, queues, the catalog, blocks, people's schedules and printer setup.
    name: 'manager',
    isAdmin: false,
    labels: { en: 'Manager', uk: 'Менеджер' },
    permissions: [
      'ai.connect',
      'blocks.manage',
      'catalog.manage',
      'catalog.merge',
      'catalog.view',
      'clearing.hold',
      'commands.give',
      'filaments.density',
      'filaments.map',
      'files.confirm',
      'files.distribute',
      'files.upload',
      'lights.control',
      'lights.use',
      'locations.manage',
      'notifications.manage',
      'notifications.view',
      'orders.manage',
      'orders.view',
      'power.manage',
      'presence.manage',
      'presence.report',
      'presence.view',
      'printers.archive',
      'printers.control',
      'printers.klipper_config',
      'printers.macros',
      'printers.maintain',
      'printers.manage',
      'printers.measure',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.override',
      'prints.pause',
      'prints.reject',
      'prints.start',
      'questions.ask',
      'queues.manage',
      'queues.rows',
      'queues.view',
      'rejects.view',
      'scheduler.mode',
      'teams.manage',
      'tokens.own',
    ],
  },
  {
    name: 'operator',
    isAdmin: false,
    labels: { en: 'Operator', uk: 'Оператор' },
    permissions: [
      'catalog.view',
      'commands.give',
      'filaments.map',
      'files.confirm',
      'files.distribute',
      'files.upload',
      'lights.control',
      'lights.use',
      'notifications.view',
      'orders.view',
      'presence.report',
      'presence.view',
      'printers.control',
      'printers.maintain',
      'printers.measure',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.pause',
      'prints.reject',
      'prints.start',
      'questions.ask',
      'queues.rows',
      'queues.view',
      'rejects.view',
      'scheduler.mode',
      'tokens.own',
    ],
  },
  {
    // An operator who also hears of failures at any hour (notifications plan R7, roles matrix design).
    name: 'dispatcher',
    isAdmin: false,
    labels: { en: 'Dispatcher', uk: 'Диспетчер' },
    permissions: [
      'catalog.view',
      'commands.give',
      'filaments.map',
      'files.confirm',
      'files.distribute',
      'files.upload',
      'lights.control',
      'lights.use',
      'notifications.view',
      'orders.view',
      'presence.report',
      'presence.view',
      'printers.control',
      'printers.maintain',
      'printers.measure',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.dispatch',
      'prints.pause',
      'prints.reject',
      'prints.start',
      'questions.ask',
      'queues.rows',
      'queues.view',
      'rejects.view',
      'scheduler.mode',
      'tokens.own',
    ],
  },
  {
    name: 'viewer',
    isAdmin: false,
    labels: { en: 'Viewer', uk: 'Глядач' },
    permissions: [
      'catalog.view',
      'lights.use',
      'notifications.view',
      'orders.view',
      'printers.view',
      'questions.ask',
      'queues.view',
      'rejects.view',
    ],
  },
  {
    // A kiosk's role (kiosk design, section 1): a new kiosk gets it. No kiosk holds more than these,
    // whatever its roles say (printer control spec 10.4 added the four control permissions).
    name: 'kiosk',
    isAdmin: false,
    labels: { en: 'Kiosk', uk: 'Кіоск' },
    permissions: [
      'notifications.view',
      'printers.control',
      'printers.maintain',
      'printers.operate',
      'printers.view',
      'prints.cancel',
      'prints.pause',
    ],
  },
];

/** The built-in role with this machine name, or undefined for a custom role. */
export function builtinRole(name: string): BuiltinRole | undefined {
  return BUILTIN_ROLES.find((role) => role.name === name);
}

/** Whether the machine name belongs to a built-in role. */
export function isBuiltinRole(name: string): boolean {
  return builtinRole(name) !== undefined;
}

/**
 * The format of a machine name for a new role (role identity design, section 1): a lower-case letter
 * followed by lower-case letters, digits and underscores, 32 characters at most. Roles that exist
 * already keep their names whatever they look like; the rule applies to new roles only.
 */
export const ROLE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/** Whether `value` is a valid machine name for a new role. */
export function isRoleName(value: string): boolean {
  return ROLE_NAME_PATTERN.test(value);
}

/**
 * The text in the viewer's language, then in the farm's language, else null. An empty string counts as
 * missing.
 */
export function pickText(
  texts: Labels | undefined,
  viewer: Language,
  farm: Language,
): string | null {
  for (const language of [viewer, farm]) {
    const text = texts?.[language];
    if (text) return text;
  }
  return null;
}

/**
 * The name to show for a role (built-in roles design, sections 1 and 2). For the viewer's language and
 * then the farm's: the stored label, then, for a built-in role, the label in the code constant. Falls
 * back to the machine name, so a missing label never hides a role.
 */
export function roleLabel(
  role: { name: string; labels: Labels },
  viewer: Language,
  farm: Language,
): string {
  const builtin = builtinRole(role.name);
  for (const language of [viewer, farm]) {
    const text = role.labels[language] || builtin?.labels[language];
    if (text) return text;
  }
  return role.name;
}
