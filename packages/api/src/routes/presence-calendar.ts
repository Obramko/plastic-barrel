import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  addDays,
  type Clock,
  effectiveSettings,
  isoWeekday,
  localToInstant,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  LocationRepository,
  ScheduleChange,
  ScheduleRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { type PresenceStretch, presenceAndBreaksAt, WORKED_WITHIN_MS } from '../presence.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { Breaks, isRealDate, LocalDate, PersonStretch, SetBySchema, Stretch } from './schedules.ts';

/** The longest span one read gives: six weeks, a month grid. */
const MAX_DAYS = 42;

const DAY_MS = 86_400_000;

const Span = Type.Object({ from: DateTime, to: DateTime });

const ChangeSchema = Type.Object(
  {
    kind: Type.Union(
      [
        Type.Literal('stay_until'),
        Type.Literal('leave_at'),
        Type.Literal('not_coming'),
        Type.Literal('coming'),
      ],
      { description: 'What was said, as in `POST /api/presence/changes`.' },
    ),
    at: Type.Optional(DateTime),
    from: Type.Optional(DateTime),
    to: Type.Optional(DateTime),
    saidBy: SetBySchema,
    saidAt: DateTime,
  },
  {
    description:
      'A change said about the person that touches the date. It wins over the date’s exception, ' +
      'since the changes apply after the week and its exceptions. `at` for `stay_until` and ' +
      '`leave_at`, `from` and `to` for the others.',
  },
);

const DayPersonSchema = Type.Object({
  userId: Type.String({ format: 'uuid' }),
  stretches: Type.Array(
    Type.Object({
      from: DateTime,
      to: DateTime,
      latestEnd: Type.Optional(
        Type.Unsafe<Date>({
          type: 'string',
          format: 'date-time',
          description:
            'A flexible end not known yet (shift-end spec 2): the person may stay until then.',
        }),
      ),
    }),
    {
      description:
        'When the person is there that date, cut at the local midnights: a stretch past midnight ' +
        'shows on both dates.',
    },
  ),
  breaks: Type.Array(Span, { description: 'The breaks that cut the stretches that date.' }),
  away: Type.Union(
    [
      Type.Object({
        kind: Type.Union([Type.Literal('day_off'), Type.Literal('not_coming')], {
          description:
            '`day_off`: an `off` exception. `not_coming`: the person, or someone for them, said ' +
            'they will not come.',
        }),
        by: Type.Union([SetBySchema, Type.Null()], {
          description: 'Who set the day off or said it; null when not known.',
        }),
        at: Type.Union([DateTime, Type.Null()], {
          description: 'When it was said; null for a day off.',
        }),
      }),
      Type.Null(),
    ],
    {
      description:
        'Why the person is not there although their week has hours that date; null when they are.',
    },
  ),
  exceptionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The exception that made the date what it is, to remove it; null without one.',
  }),
  changes: Type.Array(ChangeSchema),
});

const CalendarSchema = Type.Object({
  from: LocalDate,
  to: LocalDate,
  operators: Type.Array(
    Type.Object({ userId: Type.String({ format: 'uuid' }), username: Type.String() }),
    {
      description:
        'Everyone who can operate printers, by username: the people to pick from when adding ' +
        'someone on a date.',
    },
  ),
  locations: Type.Array(
    Type.Object({
      locationId: Type.String({ format: 'uuid' }),
      name: Type.String(),
      timeZone: Type.String({
        description: 'The zone the dates and times are in: the location’s, else the farm’s.',
      }),
      hours: Type.Array(Stretch, { description: 'The location’s staffed hours.' }),
      hoursBreaks: Breaks,
      people: Type.Array(
        Type.Object({
          userId: Type.String({ format: 'uuid' }),
          username: Type.String(),
          weekly: Type.Array(PersonStretch),
          breaks: Breaks,
        }),
        {
          description:
            'Everyone who works at the location, as `GET /api/schedules/week` lists them. By ' +
            'username.',
        },
      ),
      days: Type.Array(
        Type.Object({
          date: LocalDate,
          staffed: Type.Array(Span, { description: 'The staffed hours that date.' }),
          closed: Type.Boolean({ description: 'Whether an `off` exception closes the date.' }),
          exceptionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
            description: 'The staffed hours’ exception on the date; null without one.',
          }),
          people: Type.Array(DayPersonSchema, {
            description:
              'Everyone there that date, and everyone whose week has hours that date but who ' +
              'will not be there.',
          }),
        }),
        { description: 'Every local date from `from` to `to`.' },
      ),
    }),
    { description: 'Every location, in their order.' },
  ),
});

type Instant = { from: Date; to: Date };

type DayPerson = {
  userId: string;
  stretches: Array<Instant & { latestEnd?: Date }>;
  breaks: Instant[];
  away: {
    kind: 'day_off' | 'not_coming';
    by: { userId: string | null; username: string } | null;
    at: Date | null;
  } | null;
  exceptionId: string | null;
  changes: SaidChange[];
};

/** The parts of `spans` between `start` and `end`; a flexible end stays on the part that ends with it. */
function cut(spans: PresenceStretch[], start: Date, end: Date) {
  return spans.flatMap((span) => {
    const from = span.from > start ? span.from : start;
    const to = span.to < end ? span.to : end;
    if (to <= from) return [];
    const whole = to.getTime() === span.to.getTime() && span.latestEnd !== undefined;
    return [{ from, to, ...(whole ? { latestEnd: span.latestEnd } : {}) }];
  });
}

const overlaps = (span: Instant, start: Date, end: Date) => span.to > start && span.from < end;

type SaidChange = {
  kind: 'stay_until' | 'leave_at' | 'not_coming' | 'coming';
  at?: Date;
  from?: Date;
  to?: Date;
  saidBy: { userId: string | null; username: string };
  saidAt: Date;
};

/** The changes said about a person that touch a date, in the shape the calendar sends. */
function changesOn(changes: ScheduleChange[], start: Date, end: Date): SaidChange[] {
  return changes.flatMap((change): SaidChange[] => {
    const said = {
      saidBy: { userId: change.saidById, username: change.saidByName },
      saidAt: change.saidAt,
    };
    switch (change.kind) {
      case 'stay_until':
        return change.until >= start && change.until <= end
          ? [{ kind: change.kind, at: change.until, ...said }]
          : [];
      case 'leave_at':
        return change.at >= start && change.at <= end
          ? [{ kind: change.kind, at: change.at, ...said }]
          : [];
      case 'not_coming':
      case 'coming':
        return overlaps(change, start, end)
          ? [{ kind: change.kind, from: change.from, to: change.to, ...said }]
          : [];
      default:
        return [];
    }
  });
}

/**
 * Who is at the farm on a span of dates (presence calendar spec 10): for every location and local
 * date the staffed hours, who is there and when, and who is away although their week says they would
 * be, worked out once per location and cut at the local midnights.
 */
export function presenceCalendarRoutes(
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
    '/api/presence/calendar',
    {
      config: { permission: 'presence.view' },
      schema: {
        tags: ['schedules'],
        description:
          'Who is at the farm on the local dates from `from` to `to`, both inclusive and at most ' +
          '42 days, for every location: the staffed hours, each person’s stretches with breaks ' +
          'and flexible ends, and why someone whose week has hours that date is away.',
        querystring: Type.Object({ from: LocalDate, to: LocalDate }),
        response: { 200: CalendarSchema, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { from, to } = request.query;
      if (!isRealDate(from) || !isRealDate(to)) {
        return reply.code(400).send(fail('invalid_request', 'Not a calendar date'));
      }
      const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
      if (days < 1 || days > MAX_DAYS) {
        return reply
          .code(400)
          .send(fail('invalid_request', `From \`from\` to \`to\`: 1 to ${MAX_DAYS} days`));
      }
      const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
      const now = deps.clock.now();
      const since = new Date(now.getTime() - WORKED_WITHIN_MS);
      const farmZone = effectiveSettings(await deps.settings.farm(), {}).timeZone;
      const operators = (await deps.accounts.listUsers())
        .filter((user) => user.permissions.includes('printers.operate'))
        .map((user) => ({ userId: user.id, username: user.username }))
        .sort((a, b) => a.username.localeCompare(b.username));
      const locations = await Promise.all(
        (await deps.locations.list()).map(async (location) => {
          const zone = zoneOf(location, farmZone);
          const [ids, hours, exceptions, changes] = await Promise.all([
            deps.schedules.peopleAt(location.id, since),
            deps.schedules.locationWeek(location.id),
            deps.schedules.exceptions(location.id, from, to),
            deps.schedules.changes(location.id, since),
          ]);
          const users = (await Promise.all(ids.map((id) => deps.accounts.getUser(id)))).flatMap(
            // Nobody plans the shifts of a blocked person; their schedule waits for the block to end.
            (user) => (user === null || user.blockedAt !== null ? [] : [user]),
          );
          const people = await Promise.all(
            users.map(async (user) => {
              const week = await deps.schedules.personWeek(user.id, location.id);
              return {
                userId: user.id,
                username: user.username,
                weekly: week.weekly,
                breaks: week.breaks,
              };
            }),
          );
          people.sort((a, b) => a.username.localeCompare(b.username));
          const spanStart = localToInstant(from, '00:00', zone);
          const spanEnd = localToInstant(addDays(to, 1), '00:00', zone);
          const { stretches, breaks } = await presenceAndBreaksAt(
            deps,
            location,
            spanStart,
            spanEnd,
          );
          return {
            locationId: location.id,
            name: location.name,
            timeZone: zone,
            hours: hours.weekly,
            hoursBreaks: hours.breaks,
            people,
            days: dates.map((date) => {
              const start = localToInstant(date, '00:00', zone);
              const end = localToInstant(addDays(date, 1), '00:00', zone);
              const weekday = isoWeekday(date);
              const exceptionOf = (userId: string | null) =>
                exceptions.find((e) => e.userId === userId && e.date === date) ?? null;
              const staffedException = exceptionOf(null);
              const dayPeople = people.flatMap((person): DayPerson[] => {
                const own = (s: PresenceStretch) => s.userId === person.userId;
                const there = cut(stretches.filter(own), start, end);
                const exception = exceptionOf(person.userId);
                const said = changes.filter((c) => c.userId === person.userId);
                const base = {
                  userId: person.userId,
                  exceptionId: exception?.id ?? null,
                  changes: changesOn(said, start, end),
                };
                if (there.length > 0) {
                  return [
                    {
                      ...base,
                      stretches: there,
                      breaks: cut(breaks.filter(own), start, end).map((b) => ({
                        from: b.from,
                        to: b.to,
                      })),
                      away: null,
                    },
                  ];
                }
                if (!person.weekly.some((s) => s.day === weekday)) return [];
                const away = (() => {
                  if (exception?.kind === 'off') {
                    return { kind: 'day_off' as const, by: exception.setBy, at: null };
                  }
                  const notComing = said.findLast(
                    (c) => c.kind === 'not_coming' && overlaps(c, start, end),
                  );
                  if (notComing === undefined) return null;
                  return {
                    kind: 'not_coming' as const,
                    by: { userId: notComing.saidById, username: notComing.saidByName },
                    at: notComing.saidAt,
                  };
                })();
                return away === null ? [] : [{ ...base, stretches: [], breaks: [], away }];
              });
              return {
                date,
                staffed: cut(
                  stretches.filter((s) => s.userId === null),
                  start,
                  end,
                ).map((s) => ({ from: s.from, to: s.to })),
                closed: staffedException?.kind === 'off',
                exceptionId: staffedException?.id ?? null,
                people: dayPeople,
              };
            }),
          };
        }),
      );
      return { from, to, operators, locations };
    },
  );
}
