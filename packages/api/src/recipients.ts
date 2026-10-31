import type {
  AudienceResolver,
  Clock,
  FarmRuntime,
  Location,
  RecipientContext,
} from '@plastic-barrel/core';
import type { AccountRepository, ScheduleRepository } from '@plastic-barrel/db';
import { presenceAt, WORKED_WITHIN_MS } from './presence.ts';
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

/** The people who hold a role that makes them an admin. */
export async function adminIds(deps: Pick<RecipientDeps, 'accounts'>): Promise<string[]> {
  const adminRoles = new Set(
    (await deps.accounts.listRoles()).filter((role) => role.isAdmin).map((role) => role.name),
  );
  return (await deps.accounts.listUsers())
    .filter((user) => user.roles.some((role) => adminRoles.has(role)))
    .map((user) => user.id);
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
