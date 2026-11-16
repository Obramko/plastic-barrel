import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmHooks, WeeklyBreak, WeeklyStretch } from '@plastic-barrel/core';
import type { AccountRepository, LocationRepository, ScheduleRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { fail } from '../errors.ts';
import { announcePresence } from '../presence.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';

const LocationNotFound = fail('location_not_found', 'No such location');
const UserNotFound = fail('user_not_found', 'No such user');
const ExceptionNotFound = fail('exception_not_found', 'No such schedule exception');
const LatestOutOfOrder = fail(
  'latest_end_out_of_order',
  'A flexible end must come after the end, within 24 hours of the start',
);
const BreakOutOfOrder = fail(
  'break_ends_before_start',
  'A break must end after it starts, on the same day',
);
const FreeHoursOutOfOrder = fail(
  'free_hours_end_before_start',
  'Free hours must end after they start, on the same day',
);

const HHMM = '^([01][0-9]|2[0-3]):[0-5][0-9]$';

const Hhmm = Type.String({
  pattern: HHMM,
  description: 'A local time, "HH:MM", in the location’s time zone.',
});

export const LocalDate = Type.String({
  pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
  description: 'A local date, "YYYY-MM-DD", in the location’s time zone.',
});

export const Stretch = Type.Object({
  day: Type.Unsafe<WeeklyStretch['day']>({
    type: 'integer',
    minimum: 1,
    maximum: 7,
    description: 'The ISO weekday the stretch starts on: 1 is Monday, 7 is Sunday.',
  }),
  from: Hhmm,
  to: Type.String({
    pattern: HHMM,
    description: 'A local time, "HH:MM"; at or before `from` it ends the next day.',
  }),
});

/** A stretch of a person's week: it may have a flexible end (shift-end spec 2). */
export const PersonStretch = Type.Object({
  ...Stretch.properties,
  latest: Type.Optional(
    Type.String({
      pattern: HHMM,
      description:
        'A flexible end, local "HH:MM": the person may stay until then, and the farm asks until ' +
        'when when it matters. After `to` and within 24 hours of `from`; at or before `from` it ' +
        'falls on the next day.',
    }),
  ),
});

export const Break = Type.Object({
  days: Type.Array(
    Type.Unsafe<WeeklyBreak['days'][number]>({ type: 'integer', minimum: 1, maximum: 7 }),
    {
      minItems: 1,
      maxItems: 7,
      uniqueItems: true,
      description: 'The ISO weekdays the break falls on: 1 is Monday, 7 is Sunday.',
    },
  ),
  from: Hhmm,
  to: Type.String({
    pattern: HHMM,
    description: 'A local time, "HH:MM", later than `from`: a break ends the day it starts.',
  }),
});

export const Breaks = Type.Array(Break, {
  maxItems: 28,
  description:
    'Breaks that repeat every week, such as lunch (scheduler spec 4.1b): they cut the weekly ' +
    'stretches on their days, not the exceptions or the announced changes.',
});

export const FreeHours = Type.Array(
  Type.Object({
    days: Type.Array(
      Type.Unsafe<WeeklyBreak['days'][number]>({ type: 'integer', minimum: 1, maximum: 7 }),
      {
        minItems: 1,
        maxItems: 7,
        uniqueItems: true,
        description: 'The ISO weekdays the hours fall on: 1 is Monday, 7 is Sunday.',
      },
    ),
    from: Hhmm,
    to: Type.String({
      pattern: HHMM,
      description: 'A local time, "HH:MM", later than `from`: the hours end the day they start.',
    }),
  }),
  {
    maxItems: 28,
    description:
      'Hours that repeat every week in which whoever the week belongs to has time for hassle ' +
      'plates (scheduler spec 17.4). They mark the weekly stretches on their days and add no ' +
      'presence; saying "busy" ends them for that day.',
  },
);

/** A week as the API sends it (scheduler spec 4.1, 4.1b, 17.4). */
const Weekly = Type.Object({
  weekly: Type.Array(Stretch, {
    maxItems: 56,
    description: 'The stretches of a week; an empty list means none.',
  }),
  breaks: Breaks,
  freeHours: FreeHours,
});

/** Who did something; `userId` is null once that account is deleted. */
export const SetBySchema = Type.Object({
  userId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  username: Type.String(),
});

/** A person's week as the API sends it, with flexible ends (shift-end spec 2). */
const PersonWeekly = Type.Object({
  weekly: Type.Array(PersonStretch, {
    maxItems: 56,
    description: 'The stretches of a week; an empty list means none.',
  }),
  breaks: Breaks,
  freeHours: FreeHours,
  changedBy: Type.Union([SetBySchema, Type.Null()], {
    description:
      'Who last changed the week: the person or someone who manages presence; null when not known.',
  }),
  changedAt: Type.Union([DateTime, Type.Null()]),
});

/** A week as the API takes it: without `breaks` or `freeHours`, the stored ones stay. */
const WeeklyBody = Type.Object({
  weekly: Weekly.properties.weekly,
  breaks: Type.Optional(Breaks),
  freeHours: Type.Optional(FreeHours),
});

/** A person's week as the API takes it. */
const PersonWeeklyBody = Type.Object({
  weekly: PersonWeekly.properties.weekly,
  breaks: Type.Optional(Breaks),
  freeHours: Type.Optional(FreeHours),
});

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Whether every flexible end comes after its stretch's end, within 24 hours of its start. */
function latestInOrder(weekly: Array<{ from: string; to: string; latest?: string }>): boolean {
  return weekly.every(({ from, to, latest }) => {
    if (latest === undefined) return true;
    const start = minutes(from);
    const unroll = (hhmm: string) => (hhmm <= from ? minutes(hhmm) + 1440 : minutes(hhmm));
    return unroll(latest) > unroll(to) && unroll(latest) - start <= 1440;
  });
}

/** Whether every break, or every span of free hours, ends after it starts. */
const inOrder = (spans: Array<{ from: string; to: string }> | undefined) =>
  (spans ?? []).every((one) => one.to > one.from);

const UserLocationParams = Type.Object({
  userId: Type.String({ format: 'uuid' }),
  locationId: Type.String({ format: 'uuid' }),
});
const LocationParams = Type.Object({ locationId: Type.String({ format: 'uuid' }) });

export const ExceptionSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  locationId: Type.String({ format: 'uuid' }),
  userId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The person; `null` for the location’s staffed hours.',
  }),
  date: LocalDate,
  kind: Type.Union([Type.Literal('off'), Type.Literal('present')], {
    description: '`off`: nobody that day. `present`: an extra stretch from `from` to `to`.',
  }),
  from: Type.Union([Hhmm, Type.Null()]),
  to: Type.Union([Hhmm, Type.Null()]),
  avoidRunouts: Type.Boolean({
    description: 'On a row of the staffed hours: whether prints avoid running out that day.',
  }),
  latest: Type.Union([Hhmm, Type.Null()], {
    description:
      'The flexible end of a `present` stretch (shift-end spec 2): the person may stay until then. ' +
      'After `to` and within 24 hours of `from`; at or before `from` it falls on the next day.',
  }),
  instead: Type.Boolean({
    description:
      'On a `present` row: its stretch takes the place of the week’s stretches that start that ' +
      'date, with their breaks, rather than adding to them.',
  }),
  setBy: Type.Union([SetBySchema, Type.Null()], {
    description: 'Who set it; null for exceptions set before it was kept.',
  }),
});

/** Whether `date` is a real calendar date written "YYYY-MM-DD". */
export function isRealDate(date: string): boolean {
  const [year, month, day] = date.split('-').map(Number);
  const parsed = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return parsed.toISOString().slice(0, 10) === date;
}

const holds = (principal: Principal, permission: string) => principal.permissions.has(permission);

/** Who makes a change, as the repository records it. */
const byOf = (principal: Principal | null) => ({
  id: principal?.userId ?? null,
  name: principal?.username ?? '',
});

/**
 * Weekly schedules with their breaks, staffed hours and date exceptions (scheduler spec 4.1, 4.1a,
 * 4.1b). Everyone who can
 * operate printers edits their own schedule and exceptions; `presence.manage` edits anyone's, and
 * `locations.manage` the staffed hours of a location.
 */
export function scheduleRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    locations: LocationRepository;
    schedules: ScheduleRepository;
    hooks: FarmHooks;
    clock: { now(): Date };
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['schedules'];
  const announce = (locationId: string) =>
    announcePresence({ hooks: deps.hooks, log: app.log }, locationId, null);

  api.get(
    '/api/schedules/me/:locationId',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description: 'Your weekly schedule at a location; empty when you have none.',
        params: LocationParams,
        response: { 200: PersonWeekly, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { locationId } = request.params;
      if ((await deps.locations.get(locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      const userId = request.principal?.userId ?? '';
      return await deps.schedules.personWeek(userId, locationId);
    },
  );

  api.put(
    '/api/schedules/me/:locationId',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Sets your weekly schedule at a location, replacing the old one; without `breaks` or ' +
          '`freeHours` the stored ones stay. Only people who can operate printers make presence, so the ' +
          'schedule of anyone else has no effect.',
        params: LocationParams,
        body: PersonWeeklyBody,
        response: { 200: PersonWeekly, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { locationId } = request.params;
      if ((await deps.locations.get(locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      if (!inOrder(request.body.breaks)) return reply.code(400).send(BreakOutOfOrder);
      if (!inOrder(request.body.freeHours)) return reply.code(400).send(FreeHoursOutOfOrder);
      if (!latestInOrder(request.body.weekly)) return reply.code(400).send(LatestOutOfOrder);
      const userId = request.principal?.userId ?? '';
      await deps.schedules.setPersonSchedule(
        userId,
        locationId,
        request.body.weekly,
        deps.clock.now(),
        request.body.breaks,
        byOf(request.principal),
        request.body.freeHours,
      );
      await announce(locationId);
      return await deps.schedules.personWeek(userId, locationId);
    },
  );

  api.get(
    '/api/schedules/users/:userId/:locationId',
    {
      config: { permission: 'presence.view' },
      schema: {
        tags,
        description: 'Another person’s weekly schedule at a location; empty when they have none.',
        params: UserLocationParams,
        response: { 200: PersonWeekly, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { userId, locationId } = request.params;
      if ((await deps.locations.get(locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      if ((await deps.accounts.getUser(userId)) === null) return reply.code(404).send(UserNotFound);
      return await deps.schedules.personWeek(userId, locationId);
    },
  );

  api.put(
    '/api/schedules/users/:userId/:locationId',
    {
      config: { permission: 'presence.manage' },
      schema: {
        tags,
        description:
          'Sets another person’s weekly schedule at a location, replacing the old one; without ' +
          '`breaks` or `freeHours` the stored ones stay. The week records who changed it (`changedBy`), and ' +
          'the person sees it on their own week.',
        params: UserLocationParams,
        body: PersonWeeklyBody,
        response: { 200: PersonWeekly, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { userId, locationId } = request.params;
      if ((await deps.locations.get(locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      if ((await deps.accounts.getUser(userId)) === null) return reply.code(404).send(UserNotFound);
      if (!inOrder(request.body.breaks)) return reply.code(400).send(BreakOutOfOrder);
      if (!inOrder(request.body.freeHours)) return reply.code(400).send(FreeHoursOutOfOrder);
      if (!latestInOrder(request.body.weekly)) return reply.code(400).send(LatestOutOfOrder);
      await deps.schedules.setPersonSchedule(
        userId,
        locationId,
        request.body.weekly,
        deps.clock.now(),
        request.body.breaks,
        byOf(request.principal),
        request.body.freeHours,
      );
      await announce(locationId);
      return await deps.schedules.personWeek(userId, locationId);
    },
  );

  api.get(
    '/api/locations/:id/hours',
    {
      config: { permission: 'locations.manage' },
      schema: {
        tags,
        description:
          'The staffed hours of a location: when someone is there, without saying who ' +
          '(scheduler spec 4.1a). Empty when none are set.',
        params: IdParams,
        response: { 200: Weekly, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.locations.get(request.params.id)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      return await deps.schedules.locationWeek(request.params.id);
    },
  );

  api.put(
    '/api/locations/:id/hours',
    {
      config: { permission: 'locations.manage' },
      schema: {
        tags,
        description:
          'Sets the staffed hours of a location, replacing the old ones; without `breaks` or ' +
          '`freeHours` the stored ones stay.',
        params: IdParams,
        body: WeeklyBody,
        response: { 200: Weekly, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.locations.get(request.params.id)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      if (!inOrder(request.body.breaks)) return reply.code(400).send(BreakOutOfOrder);
      if (!inOrder(request.body.freeHours)) return reply.code(400).send(FreeHoursOutOfOrder);
      await deps.schedules.setLocationHours(
        request.params.id,
        request.body.weekly,
        deps.clock.now(),
        request.body.breaks,
        request.body.freeHours,
      );
      await announce(request.params.id);
      return await deps.schedules.locationWeek(request.params.id);
    },
  );

  /**
   * Whether the caller may change the exception of `userId` (null: the staffed hours). Your own needs
   * `printers.operate`; another person's `presence.manage`; the hours' `presence.manage` or
   * `locations.manage`.
   */
  function mayChange(principal: Principal, userId: string | null): boolean {
    if (userId === null) {
      return holds(principal, 'presence.manage') || holds(principal, 'locations.manage');
    }
    if (userId === principal.userId) return holds(principal, 'printers.operate');
    return holds(principal, 'presence.manage');
  }
  const anyOf = ['printers.operate', 'presence.manage', 'locations.manage'] as const;
  const refuse = fail('missing_permission', 'Missing permission for that schedule');

  api.get(
    '/api/schedules/exceptions',
    {
      config: { permission: [...anyOf, 'presence.view'] },
      schema: {
        tags,
        description:
          'Date exceptions at a location on the local dates from `from` to `to`, both inclusive. ' +
          'With `presence.view` or `locations.manage` every row is listed, the staffed hours’ ' +
          'too; otherwise only your own.',
        querystring: Type.Object({
          locationId: Type.String({ format: 'uuid' }),
          from: LocalDate,
          to: LocalDate,
        }),
        response: {
          200: Type.Array(ExceptionSchema),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      const { locationId, from, to } = request.query;
      if (principal === null) return reply.code(403).send(refuse);
      if (!isRealDate(from) || !isRealDate(to)) {
        return reply.code(400).send(fail('invalid_request', 'Not a calendar date'));
      }
      if ((await deps.locations.get(locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      const all = holds(principal, 'presence.view') || holds(principal, 'locations.manage');
      const rows = await deps.schedules.exceptions(locationId, from, to);
      return rows
        .filter((row) => all || row.userId === principal.userId)
        .map((row) => ({ ...row, locationId }));
    },
  );

  api.post(
    '/api/schedules/exceptions',
    {
      config: { permission: anyOf },
      schema: {
        tags,
        description:
          'Sets the exception of a person, or of the staffed hours, on a local date, replacing ' +
          'the one already there. Without `userId` it is yours (`printers.operate`); another ' +
          'person’s needs `presence.manage`; `userId: null` is the staffed hours and needs ' +
          '`presence.manage` or `locations.manage`. `kind: off` takes no times; `present` needs ' +
          '`from` and `to`, and may take `latest` and `instead` (other hours in place of the ' +
          'week). `avoidRunouts` counts on the staffed hours only.',
        body: Type.Object({
          locationId: Type.String({ format: 'uuid' }),
          // `null` first: the body parser would coerce it to "" for a string branch tried before it.
          userId: Type.Optional(Type.Union([Type.Null(), Type.String({ format: 'uuid' })])),
          date: LocalDate,
          kind: Type.Union([Type.Literal('off'), Type.Literal('present')]),
          from: Type.Optional(Hhmm),
          to: Type.Optional(Hhmm),
          latest: Type.Optional(
            Type.Union([Type.Null(), Hhmm], {
              description: 'A flexible end of a `present` stretch, as on the exception.',
            }),
          ),
          instead: Type.Optional(
            Type.Boolean({
              description:
                'A `present` stretch in place of the week’s that date, not in addition to it.',
            }),
          ),
          avoidRunouts: Type.Optional(Type.Boolean()),
        }),
        response: { 201: ExceptionSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) return reply.code(403).send(refuse);
      const body = request.body;
      const userId = body.userId === undefined ? principal.userId : body.userId;
      if (!mayChange(principal, userId)) return reply.code(403).send(refuse);
      if (!isRealDate(body.date)) {
        return reply.code(400).send(fail('invalid_request', 'Not a calendar date'));
      }
      const timed = body.kind === 'present';
      const latest = body.latest ?? null;
      const extras = latest !== null || body.instead === true;
      if (timed !== (body.from !== undefined && body.to !== undefined) || (!timed && extras)) {
        return reply
          .code(400)
          .send(
            fail(
              'invalid_request',
              'A `present` exception needs `from` and `to`; `off` takes no times',
            ),
          );
      }
      if (
        latest !== null &&
        !latestInOrder([{ from: body.from ?? '', to: body.to ?? '', latest }])
      ) {
        return reply.code(400).send(LatestOutOfOrder);
      }
      if ((await deps.locations.get(body.locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      if (userId !== null && (await deps.accounts.getUser(userId)) === null) {
        return reply.code(404).send(UserNotFound);
      }
      const exception = {
        userId,
        date: body.date,
        kind: body.kind,
        from: body.from ?? null,
        to: body.to ?? null,
        avoidRunouts: userId === null && body.avoidRunouts === true,
        latest,
        instead: body.instead === true,
      };
      const by = byOf(principal);
      const id = await deps.schedules.setException(body.locationId, exception, by);
      await announce(body.locationId);
      return reply.code(201).send({
        id,
        locationId: body.locationId,
        ...exception,
        setBy: { userId: by.id, username: by.name },
      });
    },
  );

  api.delete(
    '/api/schedules/exceptions/:id',
    {
      config: { permission: anyOf },
      schema: {
        tags,
        description:
          'Removes an exception. The same permissions apply as for setting one: your own needs ' +
          '`printers.operate`, another person’s `presence.manage`, the staffed hours’ ' +
          '`presence.manage` or `locations.manage`.',
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      const exception = await deps.schedules.exception(request.params.id);
      if (exception === null) return reply.code(404).send(ExceptionNotFound);
      if (principal === null || !mayChange(principal, exception.userId)) {
        return reply.code(403).send(refuse);
      }
      await deps.schedules.removeException(exception.id);
      await announce(exception.locationId);
      return reply.code(204).send(null);
    },
  );
}
