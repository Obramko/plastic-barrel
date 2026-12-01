import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type QuietWindow, weekIsValid } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import type { QuietHoursService, QuietUntilChoice } from '../quiet-hours.ts';
import { DateTime } from '../schemas.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { QuietModesBody } from './chat-settings.ts';

const Hhmm = Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' });
const Window = Type.Object({
  day: Type.Integer({ minimum: 1, maximum: 7, description: 'ISO weekday, 1 is Monday.' }),
  from: Hhmm,
  to: { ...Hhmm, description: 'Local "HH:MM"; at or before `from` the window ends the next day.' },
});
const Stretch = Type.Object({ from: DateTime, to: DateTime });
const ReportChannel = Type.Union([Type.Literal('telegram'), Type.Literal('google-chat')]);
export const QuietReportsBody = Type.Object(
  {
    evening: Type.Array(ReportChannel, { uniqueItems: true }),
    morning: Type.Array(ReportChannel, { uniqueItems: true }),
  },
  {
    description:
      'The channels that get the evening report, at the start of each quiet window, and the morning report, at its end.',
  },
);

export const QuietStateBody = Type.Object({
  weekly: Type.Array(Window, {
    description: 'At most one window per weekday, read in `timeZone`.',
  }),
  until: Type.Union([DateTime, Type.Null()], {
    description: 'The end of the one-off "do not disturb"; null for none.',
  }),
  dangerRings: Type.Boolean({
    description: 'Whether danger to the hardware still rings during quiet hours.',
  }),
  modes: QuietModesBody,
  reports: QuietReportsBody,
  timeZone: Type.String({ description: 'The person’s time zone, which the windows follow.' }),
  quietUntil: Type.Union([DateTime, Type.Null()], {
    description: 'When the quiet stretch in force ends; null when the person is not quiet now.',
  }),
  next: Type.Union([Stretch, Type.Null()], {
    description: 'The next quiet stretch to begin within a week; null for none.',
  }),
});

const UntilBody = Type.Union([
  Type.Object({
    until: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
      description: 'When "do not disturb" ends, at most a week ahead; null ends it now.',
    }),
  }),
  Type.Object({
    morning: Type.Literal(true, {
      description:
        'Until the end of the quiet window in force, else of the next one to begin within a ' +
        'day, else 08:00 in the person’s time zone.',
    }),
  }),
]);

const BAD_WEEK = fail('invalid_quiet_week', 'At most one quiet window per weekday');
const BAD_UNTIL = fail(
  'invalid_quiet_until',
  '"Do not disturb" must end after now and at most a week ahead',
);

function choiceOf(body: { until: string | null } | { morning: true }): QuietUntilChoice {
  if ('morning' in body) return { morning: true };
  return { until: body.until === null ? null : new Date(body.until) };
}

/**
 * Quiet hours (spec 4.8.3a): a person reads and sets their own week of quiet windows, the danger
 * switch and a one-off "do not disturb"; a channel extension does the last for a linked private chat.
 */
export function quietHoursRoutes(
  app: FastifyInstance,
  deps: { quiet: QuietHoursService; channels: ChannelRepository; accounts: AccountRepository },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['notifications'];
  const signedIn = { permission: 'authenticated' as const };

  api.get(
    '/api/me/quiet-hours',
    {
      config: signedIn,
      schema: {
        tags,
        description: 'Your quiet hours and whether you are quiet now.',
        response: { 200: QuietStateBody },
      },
    },
    async (request) => deps.quiet.state(request.principal?.userId ?? ''),
  );

  api.put(
    '/api/me/quiet-hours',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'Sets your week of quiet windows and the danger switch, and the modes and reports when given; "do not disturb" stays as it is.',
        body: Type.Object({
          weekly: Type.Array(Window),
          dangerRings: Type.Boolean(),
          modes: Type.Optional(QuietModesBody),
          reports: Type.Optional(QuietReportsBody),
        }),
        response: { 200: QuietStateBody, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const weekly = request.body.weekly as QuietWindow[];
      if (!weekIsValid(weekly)) return reply.code(400).send(BAD_WEEK);
      const sorted = [...weekly].sort((a, b) => a.day - b.day);
      const { modes, reports } = request.body;
      return deps.quiet.setWeek(request.principal?.userId ?? '', sorted, request.body.dangerRings, {
        ...(modes === undefined ? {} : { modes }),
        ...(reports === undefined ? {} : { reports }),
      });
    },
  );

  api.put(
    '/api/me/quiet-hours/until',
    {
      config: signedIn,
      schema: {
        tags,
        description: 'Sets or ends your one-off "do not disturb".',
        body: UntilBody,
        response: { 200: QuietStateBody, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const state = await deps.quiet.setUntil(
        request.principal?.userId ?? '',
        choiceOf(request.body),
      );
      return state === null ? reply.code(400).send(BAD_UNTIL) : state;
    },
  );

  api.get(
    '/api/channel-links/:channel/:address/quiet-until',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension reads the quiet hours of a linked private chat’s user. 404 for a ' +
          'chat that is not a linked private chat.',
        params: ChatParams,
        querystring: ActorQuery,
        response: { 200: QuietStateBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(deps, request.params, reply, null, request.query.actor);
      if (user === null) return reply;
      return deps.quiet.state(user.userId);
    },
  );

  api.put(
    '/api/channel-links/:channel/:address/quiet-until',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension sets or ends "do not disturb" for a linked private chat’s user, ' +
          'with the same body as `PUT /api/me/quiet-hours/until`. 404 for a chat that is not a ' +
          'linked private chat (a group is not one person).',
        params: ChatParams,
        querystring: ActorQuery,
        body: UntilBody,
        response: { 200: QuietStateBody, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(deps, request.params, reply, null, request.query.actor);
      if (user === null) return reply;
      const state = await deps.quiet.setUntil(user.userId, choiceOf(request.body));
      return state === null ? reply.code(400).send(BAD_UNTIL) : state;
    },
  );
}
