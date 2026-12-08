import {
  addDays,
  type Clock,
  callSafely,
  effectiveSettings,
  type FarmHooks,
  type Location,
  localDate,
  type Presence,
  type PresenceChange,
  presenceWithBreaks,
  withDayEnds,
  zoneOf,
} from '@plastic-barrel/core';
import type { AccountRepository, ScheduleRepository } from '@plastic-barrel/db';
import type { FastifyBaseLogger } from 'fastify';
import type { SettingsService } from './settings.ts';

const DAY_MS = 86_400_000;

/**
 * How far back people count as working at a location (H27): anyone with a schedule there, or an
 * exception or an announced change in this window.
 */
export const WORKED_WITHIN_MS = 8 * 7 * DAY_MS;

/** Tells the hook listeners that presence at a location changed. */
export async function announcePresence(
  deps: { hooks: FarmHooks; log: FastifyBaseLogger },
  locationId: string,
  change: PresenceChange | null,
): Promise<void> {
  await callSafely(deps.hooks.presenceChanged, { locationId, change }, (error, tap) =>
    deps.log.warn({ err: error, tap }, 'presenceChanged listener failed'),
  );
}

/** A stretch of presence with the name of the person; both null for the staffed hours. */
export interface PresenceStretch {
  userId: string | null;
  username: string | null;
  from: Date;
  to: Date;
  /** A flexible end not known yet (shift-end spec 2); absent otherwise. */
  latestEnd?: Date;
}

export type PresenceDeps = {
  accounts: AccountRepository;
  schedules: ScheduleRepository;
  settings: SettingsService;
  clock: Clock;
};

/**
 * Who is at a location between `from` and `to`: the staffed hours and every person who can clear
 * plates, from their schedules, exceptions and the changes said so far. Each change applies as of
 * when it was said, so an old "I'll stay until 23:00" does not cut today's stretch.
 */
export async function presenceAt(
  deps: PresenceDeps,
  location: Location,
  from: Date,
  to: Date,
): Promise<DayStretch[]> {
  return (await presenceAndBreaksAt(deps, location, from, to)).stretches;
}

/** A stretch with when its owner leaves that day, past any break (`withDayEnds`). */
export interface DayStretch extends PresenceStretch {
  dayEnd: Date;
}

/**
 * The stretches of `presenceAt` and the breaks that cut them (scheduler spec 4.1b). A break has the
 * same shape as a stretch: the span the person is away and comes back. Each stretch knows the end
 * of its owner's day, worked out before the span cuts off the stretches outside it.
 */
export async function presenceAndBreaksAt(
  deps: PresenceDeps,
  location: Location,
  from: Date,
  to: Date,
): Promise<{ stretches: DayStretch[]; breaks: PresenceStretch[] }> {
  const now = deps.clock.now();
  const farm = effectiveSettings(await deps.settings.farm(), {});
  const zone = zoneOf(location, farm.timeZone);
  const since = new Date(now.getTime() - WORKED_WITHIN_MS);
  const users = (
    await Promise.all(
      (await deps.schedules.peopleAt(location.id, since)).map((id) => deps.accounts.getUser(id)),
    )
  ).filter((user) => user !== null);
  const people = await Promise.all(
    users.map(async (user) => ({
      userId: user.id,
      ...(await deps.schedules.personWeek(user.id, location.id)),
      mayOperate: user.permissions.includes('printers.operate'),
    })),
  );
  // A stretch that reaches into the span may start a day before it, or be stretched by a change.
  const wideFrom = new Date(from.getTime() - DAY_MS);
  const wideTo = new Date(to.getTime() + DAY_MS);
  const exceptions = await deps.schedules.exceptions(
    location.id,
    addDays(localDate(wideFrom, zone), -1),
    addDays(localDate(wideTo, zone), 1),
  );
  const hours = await deps.schedules.locationWeek(location.id);
  const changes = await deps.schedules.changes(location.id, since);
  const { presence, breaks } = presenceWithBreaks(
    {
      locationId: location.id,
      zone,
      hours: hours.weekly,
      hoursBreaks: hours.breaks,
      assumedDays: hours.assumedDays,
      people,
      exceptions: exceptions.map((e) => ({
        userId: e.userId,
        date: e.date,
        kind: e.kind,
        ...(e.from === null ? {} : { from: e.from }),
        ...(e.to === null ? {} : { to: e.to }),
        ...(e.latest === null ? {} : { latest: e.latest }),
        ...(e.instead ? { instead: true } : {}),
      })),
      changes,
      dropInS: farm.dropInMin * 60,
    },
    wideFrom,
    wideTo,
    now,
  );
  const names = new Map(users.map((user) => [user.id, user.username]));
  const inSpan = (p: { from: Date; to: Date }) => p.to > from && p.from < to;
  const named = (p: {
    userId: string | null;
    from: Date;
    to: Date;
    latestEnd?: Date;
  }): PresenceStretch => ({
    userId: p.userId,
    username: p.userId === null ? null : (names.get(p.userId) ?? null),
    from: p.from,
    to: p.to,
    ...(p.latestEnd === undefined ? {} : { latestEnd: p.latestEnd }),
  });
  return {
    stretches: withDayEnds(presence, zone)
      .filter(inSpan)
      .map((p) => ({ ...named(p), dayEnd: p.dayEnd })),
    breaks: breaks.filter(inSpan).map(named),
  };
}

/**
 * Who is at a location between two moments, person by person and the staffed hours, as the player
 * reads presence; for a forecast that reaches further than the stored read's two days. `windowsOf`
 * merges them into the windows when someone is there.
 */
export async function presenceStretches(
  deps: PresenceDeps,
  location: Location,
  from: Date,
  to: Date,
): Promise<Presence[]> {
  const { stretches } = await presenceAndBreaksAt(deps, location, from, to);
  return stretches
    .filter((stretch) => stretch.to > from)
    .map((stretch) => ({
      locationId: location.id,
      userId: stretch.userId,
      from: stretch.from,
      to: stretch.to,
    }));
}
