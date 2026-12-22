import {
  type AudienceResolver,
  type Clock,
  type FarmRuntime,
  type Location,
  type NotificationAudiences,
  onShift,
  type RecipientContext,
  type ShiftResolver,
} from '@plastic-barrel/core';
import type { AccountRepository, ScheduleRepository } from '@plastic-barrel/db';
import { presenceAt, WORKED_WITHIN_MS } from './presence.ts';
import type { PresenceInputs } from './presence-inputs.ts';
import { BLOCK_HORIZON_MS } from './print-blocks.ts';
import type { SettingsService } from './settings.ts';

interface RecipientDeps {
  accounts: AccountRepository;
  schedules: ScheduleRepository;
  settings: SettingsService;
  clock: Clock;
}

/** A span of time at a location; `to` is null for one that has no end within the horizon. */
export interface Window {
  from: Date;
  to: Date | null;
}

/**
 * The people with presence at `location` during `windows` (worked out the way `GET /api/presence`
 * does), looking no further than `end`.
 */
export async function onShiftAt(
  deps: RecipientDeps,
  location: Location,
  windows: Window[],
  end: Date,
): Promise<string[]> {
  const first = windows[0];
  if (first === undefined) return [];
  const last = windows.reduce((to, w) => Math.max(to, w.to?.getTime() ?? end.getTime()), 0);
  const presence = await presenceAt(deps, location, first.from, new Date(last));
  const people = new Set<string>();
  for (const stretch of presence) {
    const overlaps = windows.some((w) => stretch.from < (w.to ?? end) && stretch.to > w.from);
    if (stretch.userId !== null && overlaps) people.add(stretch.userId);
  }
  return [...people];
}

/** Everyone who works at any of the locations (H27). */
export async function atLocations(
  deps: Pick<RecipientDeps, 'schedules' | 'clock'>,
  locations: Location[],
): Promise<string[]> {
  const since = new Date(deps.clock.now().getTime() - WORKED_WITHIN_MS);
  const people = await Promise.all(
    locations.map((location) => deps.schedules.peopleAt(location.id, since)),
  );
  return people.flat();
}

/**
 * The people who manage farm settings, who hear of AI keys (AI key expiry spec): `settings.manage`
 * and `notifications.view`, in the app only.
 */
export async function settingsManagers(deps: Pick<RecipientDeps, 'accounts'>): Promise<string[]> {
  return (await deps.accounts.listUsers())
    .filter(
      (user) =>
        user.permissions.includes('notifications.view') &&
        user.permissions.includes('settings.manage'),
    )
    .map((user) => user.id);
}

/** The people who hold a role that makes them an admin and are not blocked. */
export async function adminIds(deps: Pick<RecipientDeps, 'accounts'>): Promise<string[]> {
  const adminRoles = new Set(
    (await deps.accounts.listRoles()).filter((role) => role.isAdmin).map((role) => role.name),
  );
  return (await deps.accounts.listUsers())
    .filter((user) => user.blockedAt === null && user.roles.some((role) => adminRoles.has(role)))
    .map((user) => user.id);
}

/**
 * Who hears of notifications whatever their shift (notifications plan R6, R7): the dispatchers, who
 * hold `prints.dispatch`, and the people who switched `wakeOnFailure` on; the managers, who hold
 * `printers.manage` and hear that a printer went to repair; and the people who hold
 * `printers.control`, the only ones who hear of a pause and of heat left on ({12.4bg}). All need
 * `notifications.view`, without which no chat gets anything.
 */
export function notificationAudiences(deps: {
  accounts: Pick<AccountRepository, 'listUsers'>;
  settings: Pick<SettingsService, 'effective'>;
}): NotificationAudiences {
  const viewers = async () =>
    (await deps.accounts.listUsers()).filter((user) =>
      user.permissions.includes('notifications.view'),
    );
  return {
    dispatchers: async () =>
      (await viewers())
        .filter((user) => user.permissions.includes('prints.dispatch'))
        .map((user) => user.id),
    managers: async () =>
      (await viewers())
        .filter((user) => user.permissions.includes('printers.manage'))
        .map((user) => user.id),
    controllers: async () =>
      (await viewers())
        .filter((user) => user.permissions.includes('printers.control'))
        .map((user) => user.id),
    wakeOnFailure: async () => {
      const woken: string[] = [];
      for (const user of await viewers()) {
        if ((await deps.settings.effective(user.id)).wakeOnFailure === 'on') woken.push(user.id);
      }
      return woken;
    },
  };
}

/**
 * Who a clearing hold's announcement names (scheduler spec 5.8). A hold covers the whole farm, so
 * "everyone at the location" is everyone at every location, and "on shift" is whoever has presence
 * at any location while the hold lasts, or in the next eight days when it has no end.
 */
export function holdAudience(deps: RecipientDeps & { farm: Pick<FarmRuntime, 'locations'> }) {
  const resolve: AudienceResolver = async (announcement, window) => {
    const { recipients } = announcement;
    const locations = deps.farm.locations();
    const end = window.to ?? new Date(window.from.getTime() + BLOCK_HORIZON_MS);
    const onShift: string[] = [];
    if (recipients === 'on_shift') {
      for (const location of locations) {
        onShift.push(...(await onShiftAt(deps, location, [{ from: window.from, to: end }], end)));
      }
    }
    const context: RecipientContext = {
      onShift,
      atLocation: recipients === 'location' ? await atLocations(deps, locations) : [],
      admins: recipients === 'admins' ? await adminIds(deps) : [],
    };
    return context;
  };
  return resolve;
}

/**
 * The people on shift at a location at a moment (spec 4.8.9), counted as the visit reminders count
 * them: inside a stretch of their presence, or past its end by no more than their own
 * `visitToleranceMin`. Nobody is on shift at a location without presence data (H5), and the
 * staffed hours are nobody's shift (H33).
 */
export function shiftResolver(deps: {
  presenceInputs: Pick<PresenceInputs, 'recentPresence'>;
  settings: Pick<SettingsService, 'effective'>;
}): ShiftResolver {
  return async (locationId, at) => {
    const presence = (await deps.presenceInputs.recentPresence()).filter(
      (stretch) => stretch.locationId === locationId,
    );
    const people = new Set(presence.flatMap((stretch) => stretch.userId ?? []));
    const onShiftNow: string[] = [];
    for (const userId of people) {
      const { visitToleranceMin } = await deps.settings.effective(userId);
      if (onShift(presence, userId, at, visitToleranceMin * 60)) onShiftNow.push(userId);
    }
    return onShiftNow;
  };
}
