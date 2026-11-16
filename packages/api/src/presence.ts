import {
  addDays,
  type Clock,
  callSafely,
  effectiveSettings,
  type FarmHooks,
  type FreeMark,
  freeMarks,
  type Location,
  localDate,
  type PresenceChange,
  presenceWithBreaks,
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

type PresenceDeps = {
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
): Promise<PresenceStretch[]> {
  return (await presenceAndFreeAt(deps, location, from, to)).stretches;
}

/**
 * The stretches of `presenceAt`, the breaks that cut them (scheduler spec 4.1b) and the free time
 * people said they have or their weekly schedules give them (spec 17.4), which only the scheduler reads: the marks do not change the
 * stretches. A break has the same shape as a stretch: the span the person is away and comes back.
 */
export async function presenceAndFreeAt(
  deps: PresenceDeps,
  location: Location,
  from: Date,
  to: Date,
): Promise<{ stretches: PresenceStretch[]; breaks: PresenceStretch[]; free: FreeMark[] }> {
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
  const named = (
    spans: Array<{ userId: string | null; from: Date; to: Date; latestEnd?: Date }>,
  ): PresenceStretch[] =>
    spans
      .filter((p) => p.to > from && p.from < to)
      .map((p) => ({
        userId: p.userId,
        username: p.userId === null ? null : (names.get(p.userId) ?? null),
        from: p.from,
        to: p.to,
        ...(p.latestEnd === undefined ? {} : { latestEnd: p.latestEnd }),
      }));
  return {
    stretches: named(presence),
    breaks: named(breaks),
    free: freeMarks(
      { locationId: location.id, zone, people, changes, hoursFree: hours.freeHours },
      wideFrom,
      wideTo,
    ).filter((mark) => mark.to > from && mark.from < to),
  };
}
