import { useLingui } from '@lingui/react/macro';
import { pickText } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useFarmLanguage, useViewerLanguage } from './labels.ts';
import { type PermissionName, permissionsQuery } from './queries.ts';

/** A heading of the roles matrix (roles matrix design). */
export type PermissionGroup = 'printers' | 'prints' | 'production' | 'people' | 'places' | 'farm';

/**
 * The permissions the core knows (docs/api/permissions.md) in the groups and the order the matrix
 * lists them. Every core permission stands in exactly one group; the type check below fails when one
 * is missing.
 */
export const PERMISSION_GROUPS = [
  {
    group: 'printers',
    permissions: [
      'printers.view',
      'printers.operate',
      'printers.control',
      'printers.maintain',
      'printers.measure',
      'printers.macros',
      'printers.console',
      'printers.manage',
      'printers.klipper_config',
      'printers.archive',
      'printers.delete',
    ],
  },
  {
    group: 'prints',
    permissions: [
      'files.upload',
      'files.confirm',
      'files.distribute',
      'prints.start',
      'prints.pause',
      'prints.cancel',
      'prints.override',
      'prints.dispatch',
      'rejects.view',
      'prints.reject',
      'clearing.hold',
      'scheduler.mode',
    ],
  },
  {
    group: 'production',
    permissions: [
      'catalog.view',
      'catalog.manage',
      'catalog.merge',
      'filaments.map',
      'filaments.density',
      'orders.view',
      'orders.manage',
      'queues.view',
      'queues.manage',
      'queues.rows',
      'blocks.manage',
    ],
  },
  {
    group: 'people',
    permissions: [
      'presence.view',
      'presence.manage',
      'presence.report',
      'teams.manage',
      'notifications.view',
      'notifications.manage',
      'questions.ask',
      'commands.give',
      'ai.connect',
      'tokens.own',
    ],
  },
  {
    group: 'places',
    permissions: [
      'lights.use',
      'lights.control',
      'lights.manage',
      'power.manage',
      'locations.manage',
    ],
  },
  {
    group: 'farm',
    permissions: [
      'settings.manage',
      'system.view',
      'logs.manage',
      'farm.backup',
      'farm.restore',
      'kiosks.manage',
      'channels.link',
      'channels.credentials',
      'passwords.reset',
      'scheduler.decide',
      'users.manage',
      'roles.manage',
    ],
  },
] as const satisfies readonly { group: PermissionGroup; permissions: readonly PermissionName[] }[];

/** Every core permission, in the matrix's order. */
export const PERMISSIONS: readonly PermissionName[] = PERMISSION_GROUPS.flatMap(
  (entry) => entry.permissions,
);

// A core permission that no group lists fails the type check here.
type Ungrouped = Exclude<PermissionName, (typeof PERMISSION_GROUPS)[number]['permissions'][number]>;
const everyPermissionGrouped: [Ungrouped] extends [never] ? true : Ungrouped = true;
void everyPermissionGrouped;

/**
 * Grant only to people you would make admins: whoever holds `users.manage` or `roles.manage` can give
 * themselves everything else, `passwords.reset` makes links that set the password of anyone with a
 * linked chat, and `lights.manage` chooses the addresses the server calls.
 */
export const RESTRICTED: readonly string[] = [
  'users.manage',
  'roles.manage',
  'passwords.reset',
  'lights.manage',
];

/** Every known permission first, then any a newer server reports, so none is hidden. */
export function allPermissions(seen: Iterable<string>): string[] {
  const known: string[] = [...PERMISSIONS];
  const extra = [...new Set(seen)].filter((name) => !known.includes(name)).sort();
  return [...known, ...extra];
}

/**
 * Tells a permission the farm no longer knows: stored on a role, but neither in the core list nor
 * reported by the server. Nothing is stale until the server's list has arrived.
 */
export function useIsStalePermission(): (name: string) => boolean {
  const known = useQuery(permissionsQuery(useApi())).data;
  return (name) =>
    known !== undefined &&
    !(PERMISSIONS as readonly string[]).includes(name) &&
    !known.some((item) => item.name === name);
}

/** A few words on what a permission allows, shown next to its name. */
export function usePermissionHint(): (permission: string) => string | null {
  const { t } = useLingui();
  const hints: Record<string, string> = {
    'printers.view': t`see printers`,
    'printers.operate': t`modes, checks`,
    'printers.control': t`heater targets, homing, moving the head, motors off, babystep`,
    'printers.maintain': t`load and unload filament, cold pull, levelling, bed mesh, saving to the printer's config`,
    'printers.measure': t`measure a printer's bed: heats and moves the printer`,
    'printers.macros': t`run the macros allowed on a printer`,
    'printers.console': t`read the printer's console and send it any G-code command; a wrong one can damage the printer`,
    'printers.manage': t`add, edit, printer keys`,
    'printers.klipper_config': t`change the own Klipper config the farm writes to printers; a mistake there can keep Klipper from starting`,
    'printers.archive': t`move printers to the archive and back`,
    'printers.delete': t`remove archived printers for good`,
    'clearing.hold': t`put clearing on hold`,
    'locations.manage': t`add, edit, delete locations and their settings`,
    'blocks.manage': t`set and lift print blocks`,
    'presence.view': t`everyone's week on the Schedules page; Manage presence, Report others’ presence and Manage teams include it`,
    'presence.manage': t`change anyone's weekly schedule and date exceptions, and say nobody comes tomorrow`,
    'teams.manage': t`make, change and delete the teams that queue conditions name in place of each person`,
    'presence.report': t`on the Schedules page, say for someone else that they are going, leaving, staying, on a break or not coming`,
    'notifications.view': t`read notifications`,
    'notifications.manage': t`delete all notifications`,
    'ai.connect': t`let an AI client such as Claude read what they see at the farm, customers included; the data goes to that AI’s company`,
    'questions.ask': t`ask the bot and Help questions in plain words; each may cost money at the AI provider`,
    'commands.give': t`tell the bot in plain words what to do; the bot does it after a button is pressed, and only what their other permissions allow`,
    'power.manage': t`add, edit, delete power sources`,
    'lights.use': t`looking at a camera switches its light`,
    'lights.control': t`switch lights on and off by hand`,
    'lights.manage': t`add and edit lights and their addresses`,
    'catalog.view': t`the pages of parts, products, plates and filaments; Manage the catalog includes it`,
    'catalog.manage': t`parts, products, plates, customers, named colours, filament profiles`,
    'catalog.merge': t`make parts that are the same thing one part; it cannot be undone`,
    'filaments.map': t`link filaments to profiles and named colours`,
    'filaments.density': t`write the density used-up spools give to Spoolman`,
    'orders.view': t`see orders and what they made; Manage orders includes it`,
    'orders.manage': t`create, change, pause and cancel orders, and correct what they made`,
    'queues.view': t`see the Queues page; Manage queues includes it`,
    'queues.manage': t`create, rename, reorder and delete queues, and choose the printers each serves`,
    'queues.rows': t`put plates into the queues of locations, and pause rows, parts and products`,
    'files.upload': t`upload gcode files from the browser or the API`,
    'files.confirm': t`link uploaded files to plates or discard them`,
    'files.distribute': t`send a plate's newest version to printers ahead of a start`,
    'prints.start': t`start a print from the manager, with its spool`,
    'prints.dispatch': t`hear of stopped prints, failed starts and hardware trouble at any hour, in the app and in chats`,
    'prints.pause': t`pause a print and resume it from any pause`,
    'prints.cancel': t`cancel a running or paused print`,
    'prints.override': t`start through a print block or over the power budget`,
    'rejects.view': t`the Needs details list and its count; Reject parts of a print includes it`,
    'prints.reject': t`say that parts of a print were rejected when clearing a plate`,
    'tokens.own': t`own access tokens`,
    'channels.link': t`chat bots`,
    'channels.credentials': t`short-lived tokens for a chat bot that speaks as the farm, such as in Google Chat`,
    'scheduler.mode': t`turn auto starts on and off on the farm page, and remove an outside scheduler`,
    'scheduler.decide': t`an outside scheduler: register, read its requests and answer them`,
    'settings.manage': t`farm settings`,
    'system.view': t`the manager's own health`,
    'logs.manage': t`debug logs and their export`,
    'farm.backup': t`an archive of the whole farm`,
    'farm.restore': t`an archive into an empty farm`,
    'kiosks.manage': t`kiosks and their screens`,
    'passwords.reset': t`links for a new password, for a chat bot people ask with /password`,
    'users.manage': t`users and their roles`,
    'roles.manage': t`roles and permissions`,
  };
  return (permission) => hints[permission] ?? null;
}

/**
 * What to show for a permission: a name people read and a few words on what it allows. Core
 * permissions have texts in the app; others use the texts an extension gave (viewer's language, then
 * the farm's); with neither, the permission name stands in for the label.
 */
export function usePermissionLabel(): (name: string) => { label: string; hint: string | null } {
  const { t } = useLingui();
  const hint = usePermissionHint();
  const viewer = useViewerLanguage();
  const farm = useFarmLanguage();
  const known = useQuery(permissionsQuery(useApi())).data;
  const labels: Record<string, string> = {
    'printers.view': t`View printers`,
    'printers.operate': t`Operate printers`,
    'printers.control': t`Control printers`,
    'printers.maintain': t`Maintain printers`,
    'printers.measure': t`Measure printer beds`,
    'printers.macros': t`Run printer macros`,
    'printers.console': t`Use the printer console`,
    'printers.manage': t`Manage printers`,
    'printers.klipper_config': t`Change own Klipper config`,
    'printers.archive': t`Archive and restore printers`,
    'printers.delete': t`Delete archived printers for good`,
    'clearing.hold': t`Hold clearing`,
    'locations.manage': t`Manage locations`,
    'blocks.manage': t`Manage print blocks`,
    'presence.view': t`View everyone’s schedules`,
    'presence.manage': t`Manage presence`,
    'teams.manage': t`Manage teams`,
    'presence.report': t`Report others’ presence`,
    'notifications.view': t`View notifications`,
    'notifications.manage': t`Manage notifications`,
    'power.manage': t`Manage power sources`,
    'lights.use': t`Use camera lights`,
    'lights.control': t`Control lights`,
    'lights.manage': t`Manage lights`,
    'catalog.view': t`View the catalog`,
    'catalog.manage': t`Manage the catalog`,
    'catalog.merge': t`Merge parts`,
    'filaments.map': t`Link filaments`,
    'filaments.density': t`Correct filament density`,
    'orders.view': t`View orders`,
    'orders.manage': t`Manage orders`,
    'queues.view': t`View queues`,
    'queues.manage': t`Manage queues`,
    'queues.rows': t`Add rows to queues`,
    'files.upload': t`Upload files`,
    'files.confirm': t`Link files to plates`,
    'files.distribute': t`Send files to printers`,
    'prints.start': t`Start prints`,
    'prints.dispatch': t`Hear of free printers and failures at any hour`,
    'prints.pause': t`Pause and resume prints`,
    'prints.cancel': t`Cancel prints`,
    'prints.override': t`Override blocks and power at a start`,
    'rejects.view': t`View rejects and prints that need details`,
    'prints.reject': t`Reject parts of a print`,
    'ai.connect': t`Connect AI clients`,
    'commands.give': t`Give commands to the bot`,
    'tokens.own': t`Own access tokens`,
    'channels.link': t`Link chats`,
    'channels.credentials': t`Get chat bot tokens`,
    'scheduler.mode': t`Switch auto starts`,
    'scheduler.decide': t`Decide as an outside scheduler`,
    'settings.manage': t`Manage settings`,
    'system.view': t`See system health`,
    'logs.manage': t`Manage debug logs`,
    // A context of its own: the System tab's button of the same words is translated as an action.
    'farm.backup': t({ context: 'permission', message: 'Download the farm' }),
    'farm.restore': t`Restore the farm`,
    'kiosks.manage': t`Manage kiosks`,
    'passwords.reset': t`Reset passwords from a chat`,
    'users.manage': t`Manage users`,
    'roles.manage': t`Manage roles`,
  };
  return (name) => {
    const core = labels[name];
    if (core !== undefined) return { label: core, hint: hint(name) };
    const info = known?.find((item) => item.name === name);
    return {
      label: pickText(info?.labels, viewer, farm) ?? name,
      hint: pickText(info?.hints, viewer, farm),
    };
  };
}

/** The heading of each group of the matrix and a short line of what it holds. */
export function usePermissionGroupText(): (group: PermissionGroup | 'other') => {
  title: string;
  hint: string;
} {
  const { t } = useLingui();
  const texts: Record<PermissionGroup | 'other', { title: string; hint: string }> = {
    printers: { title: t`Printers`, hint: t`see, run, look after and set up printers` },
    prints: { title: t`Files and prints`, hint: t`files, starts, pauses, rejects and alarms` },
    production: { title: t`Production`, hint: t`the catalog, orders, queues and print blocks` },
    people: { title: t`People and notifications`, hint: t`schedules, presence and notifications` },
    places: { title: t`Lights, power and places`, hint: t`lights, power sources and locations` },
    farm: { title: t`Farm and access`, hint: t`settings, backups, chat bots, users and roles` },
    other: { title: t`Other`, hint: t`permissions from extensions or a newer server` },
  };
  return (group) => texts[group];
}
