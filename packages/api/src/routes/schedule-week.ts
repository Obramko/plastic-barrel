import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  addDays,
  type Clock,
  effectiveSettings,
  localDate,
  localToInstant,
  zoneOf,
} from '@plastic-barrel/core';
import type { AccountRepository, LocationRepository, ScheduleRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { presenceAndBreaksAt, WORKED_WITHIN_MS } from '../presence.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import {
  Breaks,
  ExceptionSchema,
  isRealDate,
  LocalDate,
  PersonStretch,
  SetBySchema,
  Stretch,
} from './schedules.ts';

/** How far ahead a person's exceptions are counted. */
const UPCOMING_DAYS = 366;

const PresenceSchema = Type.Object({
  userId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The person; `null` for the location’s staffed hours.',
  }),
  username: Type.Union([Type.String(), Type.Null()]),
  from: DateTime,
  to: DateTime,
});

const WeekSchema = Type.Object({
  locationId: Type.String({ format: 'uuid' }),
  timeZone: Type.String({
    description: 'The zone the dates and times are in: the location’s, else the farm’s.',
  }),
  from: LocalDate,
  to: Type.String({ description: 'The last local date of the week, "YYYY-MM-DD".' }),
  hours: Type.Array(Stretch, { description: 'The location’s staffed hours.' }),
  hoursBreaks: Breaks,
  people: Type.Array(
    Type.Object({
      userId: Type.String({ format: 'uuid' }),
      username: Type.String(),
      weekly: Type.Array(PersonStretch),
      breaks: Breaks,
      upcomingExceptions: Type.Integer({
        minimum: 0,
        description: 'How many of their exceptions fall on today or later.',
      }),
      changedBy: Type.Union([SetBySchema, Type.Null()], {
        description: 'Who last changed their week; null when not known.',
      }),
      changedAt: Type.Union([DateTime, Type.Null()]),
    }),
    {
      description:
        'Everyone who works at the location: a weekly schedule there, or an exception or an ' +
        'announced change in the last eight weeks. By username.',
    },
  ),
  operators: Type.Array(
    Type.Object({ userId: Type.String({ format: 'uuid' }), username: Type.String() }),
    {
      description:
        'Everyone who can operate printers, by username: the people whose presence counts, to ' +
        'pick from when changing someone’s week or presence.',
    },
  ),
  exceptions: Type.Array(ExceptionSchema, { description: 'Every exception on the week’s dates.' }),
  presence: Type.Array(PresenceSchema, {
    description:
      'Who is there during the week, as `GET /api/presence` gives it: schedules, exceptions and ' +
      'the changes said so far.',
  }),
  breaks: Type.Array(PresenceSchema, {
    description:
      'The breaks that cut the presence during the week (scheduler spec 4.1b), as ' +
      '`GET /api/presence/breaks` gives them.',
  }),
});

/**
 * One week of a location for the people who manage presence (scheduler spec 4.1): the staffed
 * hours, everyone's schedule, the exceptions and the presence that comes out of them, in one read.
 */
export function scheduleWeekRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    locations: LocationRepository;
    schedules: ScheduleRepository;
    settings: SettingsService;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/schedules/week',
    {
      config: { permission: 'presence.view' },
      schema: {
        tags: ['schedules'],
        description:
          'A week of a location from the local date `from` (seven days), for the schedules page: ' +
          'the staffed hours, every person who works there with their weekly schedule and breaks, the ' +
          'exceptions on those dates and the presence that results.',
        querystring: Type.Object({ locationId: Type.String({ format: 'uuid' }), from: LocalDate }),
        response: { 200: WeekSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { locationId, from } = request.query;
      if (!isRealDate(from)) {
        return reply.code(400).send(fail('invalid_request', 'Not a calendar date'));
      }
      const location = await deps.locations.get(locationId);
      if (location === null) {
        return reply.code(404).send(fail('location_not_found', 'No such location'));
      }
      const now = deps.clock.now();
      const zone = zoneOf(location, effectiveSettings(await deps.settings.farm(), {}).timeZone);
      const to = addDays(from, 6);
      const today = localDate(now, zone);
      const [ids, hours, exceptions, upcoming] = await Promise.all([
        deps.schedules.peopleAt(locationId, new Date(now.getTime() - WORKED_WITHIN_MS)),
        deps.schedules.locationWeek(locationId),
        deps.schedules.exceptions(locationId, from, to),
        deps.schedules.exceptions(locationId, today, addDays(today, UPCOMING_DAYS)),
      ]);
      const users = (await Promise.all(ids.map((id) => deps.accounts.getUser(id)))).flatMap(
        // Nobody plans the shifts of a blocked person; their schedule waits for the block to end.
        (user) => (user === null || user.blockedAt !== null ? [] : [user]),
      );
      const people = await Promise.all(
        users.map(async (user) => ({
          userId: user.id,
          username: user.username,
          ...(await deps.schedules.personWeek(user.id, locationId)),
          upcomingExceptions: upcoming.filter((row) => row.userId === user.id).length,
        })),
      );
      people.sort((a, b) => a.username.localeCompare(b.username));
      const operators = (await deps.accounts.listUsers())
        .filter((user) => user.permissions.includes('printers.operate'))
        .map((user) => ({ userId: user.id, username: user.username }))
        .sort((a, b) => a.username.localeCompare(b.username));
      const start = localToInstant(from, '00:00', zone);
      const end = localToInstant(addDays(from, 7), '00:00', zone);
      const { stretches, breaks } = await presenceAndBreaksAt(deps, location, start, end);
      return {
        locationId,
        timeZone: zone,
        from,
        to,
        hours: hours.weekly,
        hoursBreaks: hours.breaks,
        people,
        operators,
        exceptions: exceptions.map((row) => ({ ...row, locationId })),
        presence: stretches,
        breaks,
      };
    },
  );
}
