import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { ActionVia, Clock, FarmHooks, PresenceChange } from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  LocationRepository,
  ScheduleRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { announcePresence, presenceAndFreeAt, presenceAt, WORKED_WITHIN_MS } from '../presence.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const LocationNotFound = fail('location_not_found', 'No such location');
const UserNotFound = fail('user_not_found', 'No such user');

const HOUR_MS = 3_600_000;
const DEFAULT_SPAN_MS = 48 * HOUR_MS;
const MAX_SPAN_MS = 14 * 24 * HOUR_MS;

const StretchSchema = Type.Object({
  userId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The person; `null` for the location’s staffed hours.',
  }),
  username: Type.Union([Type.String(), Type.Null()], {
    description: 'Their username; `null` for the staffed hours.',
  }),
  from: DateTime,
  to: DateTime,
});

const Kind = Type.Union(
  [
    Type.Literal('stay_until'),
    Type.Literal('leave_at'),
    Type.Literal('not_coming'),
    Type.Literal('coming'),
    Type.Literal('free'),
    Type.Literal('busy'),
  ],
  { description: 'What is said; the fields it takes are listed with the route.' },
);

const ChangeBody = Type.Object({
  kind: Kind,
  locationId: Type.String({ format: 'uuid' }),
  // `null` first: the body parser would coerce it to "" for a string branch tried before it.
  userId: Type.Optional(
    Type.Union([Type.Null(), Type.String({ format: 'uuid' })], {
      description:
        'Whose presence changes; without it, yours. `null` is the location’s staffed hours and ' +
        'is allowed for `not_coming` only.',
    }),
  ),
  until: Type.Optional(Type.String({ format: 'date-time' })),
  at: Type.Optional(Type.String({ format: 'date-time' })),
  from: Type.Optional(Type.String({ format: 'date-time' })),
  to: Type.Optional(Type.String({ format: 'date-time' })),
  nobody: Type.Optional(
    Type.Boolean({
      description:
        'With `not_coming`: nobody, for everyone who works at the location and for its staffed ' +
        'hours. Takes no `userId`.',
    }),
  ),
});

/** What a chat can say: its own user's change; `userId` and `nobody` are dropped, not read. */
const ChatChangeBody = Type.Object(
  {
    kind: Kind,
    locationId: Type.String({ format: 'uuid' }),
    until: Type.Optional(Type.String({ format: 'date-time' })),
    at: Type.Optional(Type.String({ format: 'date-time' })),
    from: Type.Optional(Type.String({ format: 'date-time' })),
    to: Type.Optional(Type.String({ format: 'date-time' })),
  },
  { additionalProperties: false },
);

const SaidChangeSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  locationId: Type.String({ format: 'uuid' }),
  userId: Type.String({ format: 'uuid' }),
  kind: Kind,
  until: Type.Optional(DateTime),
  at: Type.Optional(DateTime),
  from: Type.Optional(DateTime),
  to: Type.Optional(DateTime),
  saidAt: DateTime,
  saidBy: Type.Object(
    {
      userId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
        description: 'Null once that account is deleted.',
      }),
      username: Type.String(),
    },
    { description: 'Who said it: the person themselves or someone who said it for them.' },
  ),
  via: Type.Union([Type.Literal('web'), Type.Literal('bot'), Type.Literal('printer'), Type.Null()]),
});

const ChatParams = Type.Object({
  channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
  address: Type.String({ minLength: 1, maxLength: 200 }),
});

type ChangeInput = Static<typeof ChangeBody>;

/** The fields each kind takes and needs; a mismatch answers the sentence. */
function shapeError(body: ChangeInput): string | null {
  const given = (['until', 'at', 'from', 'to'] as const).filter((key) => body[key] !== undefined);
  const takes: Record<ChangeInput['kind'], Array<(typeof given)[number]>> = {
    stay_until: ['until'],
    leave_at: ['at'],
    not_coming: ['from', 'to'],
    coming: ['from', 'to'],
    free: ['from', 'to'],
    busy: ['at'],
  };
  const wanted = takes[body.kind];
  if (given.length !== wanted.length || !wanted.every((key) => given.includes(key))) {
    return `${body.kind} takes ${wanted.map((key) => `\`${key}\``).join(' and ')}`;
  }
  if (body.nobody !== undefined && body.kind !== 'not_coming') {
    return '`nobody` goes with not_coming only';
  }
  if (body.nobody === true && body.userId !== undefined) return '`nobody` takes no `userId`';
  if (body.userId === null && body.kind !== 'not_coming') {
    return `${body.kind} is about a person; \`userId\` null is for not_coming`;
  }
  if (body.from !== undefined && body.to !== undefined) {
    const span = new Date(body.to).getTime() - new Date(body.from).getTime();
    if (span < 0 || (span === 0 && body.kind !== 'coming')) {
      return '`to` must come after `from`';
    }
  }
  return null;
}

/** The change as the core takes it, for `userId` (null: the staffed hours). */
function changeOf(body: ChangeInput, userId: string | null): PresenceChange {
  const base = { locationId: body.locationId };
  switch (body.kind) {
    case 'stay_until':
      return {
        ...base,
        kind: 'stay_until',
        userId: userId ?? '',
        until: new Date(body.until ?? ''),
      };
    case 'leave_at':
      return { ...base, kind: 'leave_at', userId: userId ?? '', at: new Date(body.at ?? '') };
    case 'coming':
      return {
        ...base,
        kind: 'coming',
        userId: userId ?? '',
        from: new Date(body.from ?? ''),
        to: new Date(body.to ?? ''),
      };
    case 'free':
      return {
        ...base,
        kind: 'free',
        userId: userId ?? '',
        from: new Date(body.from ?? ''),
        to: new Date(body.to ?? ''),
      };
    case 'busy':
      return { ...base, kind: 'busy', userId: userId ?? '', at: new Date(body.at ?? '') };
    case 'not_coming':
      return {
        ...base,
        kind: 'not_coming',
        userId,
        from: new Date(body.from ?? ''),
        to: new Date(body.to ?? ''),
      };
  }
}

/**
 * Who is at a location when, and what people say about it (scheduler spec 4.1, 4.2). Everyone who
 * sees printers reads presence, kiosks included; people change their own with `printers.operate`,
 * `presence.report` says another person's, and `presence.manage` the staffed hours' and "nobody".
 */
export function presenceRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    channels: ChannelRepository;
    locations: LocationRepository;
    schedules: ScheduleRepository;
    hooks: FarmHooks;
    settings: SettingsService;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['presence'];

  /** Writes the change for `target` (null: the staffed hours), or for everyone at the location. */
  async function record(
    body: ChangeInput,
    by: { id: string; name: string },
    target: string | null,
    everyone: boolean,
    via: ActionVia,
    reply: FastifyReply,
  ) {
    if ((await deps.locations.get(body.locationId)) === null) {
      return reply.code(404).send(LocationNotFound);
    }
    if (!everyone && target !== null && (await deps.accounts.getUser(target)) === null) {
      return reply.code(404).send(UserNotFound);
    }

    const now = deps.clock.now();
    const owners = everyone
      ? [
          ...(await deps.schedules.peopleAt(
            body.locationId,
            new Date(now.getTime() - WORKED_WITHIN_MS),
          )),
          null,
        ]
      : [target];
    const ids: string[] = [];
    for (const owner of owners) {
      const change = changeOf(body, owner);
      ids.push(await deps.schedules.addChange(change, by, now, via));
      await announcePresence({ hooks: deps.hooks, log: app.log }, body.locationId, change);
    }
    return reply.code(201).send({ ids });
  }

  const SpanQuery = Type.Object({
    locationId: Type.String({ format: 'uuid' }),
    from: Type.Optional(Type.String({ format: 'date-time' })),
    to: Type.Optional(Type.String({ format: 'date-time' })),
  });

  /** The location and the span a presence read asks for, or the answer that refuses it. */
  async function spanOf(query: Static<typeof SpanQuery>, reply: FastifyReply) {
    const now = deps.clock.now();
    const from = query.from === undefined ? now : new Date(query.from);
    const to =
      query.to === undefined ? new Date(from.getTime() + DEFAULT_SPAN_MS) : new Date(query.to);
    if (to <= from) {
      return {
        refused: reply.code(400).send(fail('invalid_request', '`to` must come after `from`')),
      };
    }
    if (to.getTime() - from.getTime() > MAX_SPAN_MS) {
      return {
        refused: reply.code(400).send(fail('invalid_request', 'The span is longer than 14 days')),
      };
    }
    const location = await deps.locations.get(query.locationId);
    if (location === null) return { refused: reply.code(404).send(LocationNotFound) };
    return { location, from, to };
  }

  api.get(
    '/api/presence',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'The stretches during which someone is at a location between `from` and `to` (the next ' +
          '48 hours by default; at most 14 days), earliest first: the staffed hours (`userId` ' +
          'null) and each person who can clear plates, from their weekly schedule, date ' +
          'exceptions and the changes announced so far. A stretch that reaches into the span is ' +
          'shown whole. Stretches of different people may overlap.',
        querystring: SpanQuery,
        response: { 200: Type.Array(StretchSchema), 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const span = await spanOf(request.query, reply);
      if ('refused' in span) return span.refused;
      return presenceAt(deps, span.location, span.from, span.to);
    },
  );

  api.get(
    '/api/presence/breaks',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'The breaks that cut the stretches of `GET /api/presence` over the same span, earliest ' +
          'first (scheduler spec 4.1b): weekly breaks such as lunch, and a `not_coming` said during ' +
          'a stretch that lies inside it ("Break until…"). During one the person is away, as with ' +
          '`not_coming`, and comes back at its `to`; a break they do not come back from is not ' +
          'listed. `userId` null is a break of the staffed hours. Read it beside the stretches to ' +
          'tell "on a break until 13:40" from "not here".',
        querystring: SpanQuery,
        response: { 200: Type.Array(StretchSchema), 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const span = await spanOf(request.query, reply);
      if ('refused' in span) return span.refused;
      return (await presenceAndFreeAt(deps, span.location, span.from, span.to)).breaks;
    },
  );

  api.get(
    '/api/presence/changes',
    {
      config: { permission: ['printers.operate', 'presence.view'] },
      schema: {
        tags,
        description:
          'The changes said about one person at a location in the last 24 hours, oldest first, ' +
          'each with who said it (`saidBy`): the person or someone who said it for them. Without ' +
          '`userId` they are yours; another person’s need `presence.view`.',
        querystring: Type.Object({
          locationId: Type.String({ format: 'uuid' }),
          userId: Type.Optional(Type.String({ format: 'uuid' })),
        }),
        response: { 200: Type.Array(SaidChangeSchema), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) {
        return reply.code(403).send(fail('missing_permission', 'Missing permission'));
      }
      const userId = request.query.userId ?? principal.userId;
      if (userId !== principal.userId && !principal.permissions.has('presence.view')) {
        return reply.code(403).send(fail('missing_permission', 'Missing permission presence.view'));
      }
      if ((await deps.locations.get(request.query.locationId)) === null) {
        return reply.code(404).send(LocationNotFound);
      }
      const since = new Date(deps.clock.now().getTime() - 24 * HOUR_MS);
      const changes = await deps.schedules.changesOf(request.query.locationId, since, userId);
      return changes.map(({ saidById, saidByName, ...change }) => ({
        ...change,
        userId,
        saidBy: { userId: saidById, username: saidByName },
      }));
    },
  );

  api.post(
    '/api/presence/changes',
    {
      config: { permission: ['printers.operate', 'presence.report', 'presence.manage'] },
      schema: {
        tags,
        description:
          'Announces a change of presence and records who said it. `stay_until` takes `until`, ' +
          '`leave_at` takes `at`, `not_coming` and `coming` take `from` and `to` (ISO 8601). A ' +
          '`coming` whose `to` equals `from` is a drop-in of the `dropInMin` setting. `free` ' +
          '("I have time until 14:00", `from` and `to`) and `busy` (from `at` on) do not change ' +
          'presence: they tell the scheduler whether the person has time for hassle plates ' +
          '(scheduler spec 17.4); without them a person is busy. Without ' +
          '`userId` the change is yours (`printers.operate`); another person’s needs ' +
          '`presence.report` and counts exactly as if they had said it. `userId: null` (the ' +
          'staffed hours, `not_coming` only) needs `presence.manage`. ' +
          '`not_coming` with `nobody: true` writes one change for every person who works at the ' +
          'location and one for its staffed hours, and needs `presence.manage` too. Answers the ' +
          'ids of the changes written.',
        body: ChangeBody,
        response: {
          201: Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })) }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) {
        return reply.code(403).send(fail('missing_permission', 'Missing permission'));
      }
      const body = request.body;
      const manage = principal.permissions.has('presence.manage');
      const operate = principal.permissions.has('printers.operate');
      const refuse = (permission: string) =>
        reply.code(403).send(fail('missing_permission', `Missing permission ${permission}`));
      const shape = shapeError(body);
      if (shape !== null) return reply.code(400).send(fail('invalid_request', shape));

      const everyone = body.nobody === true;
      const target = body.userId === undefined ? principal.userId : body.userId;
      if (everyone || target === null) {
        if (!manage) return refuse('presence.manage');
      } else if (target !== principal.userId) {
        if (!principal.permissions.has('presence.report')) return refuse('presence.report');
      } else if (!operate) {
        return refuse('printers.operate');
      }
      return record(
        body,
        { id: principal.userId, name: principal.username },
        target,
        everyone,
        'web',
        reply,
      );
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/presence',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension announces a change of presence for a linked private chat: the ' +
          'chat’s user says it about themselves, with the same fields and meaning as ' +
          '`POST /api/presence/changes` (without `userId` and `nobody`). 404 for a chat that is ' +
          'not a linked private chat (a group is not one person), 403 when its user lacks ' +
          '`printers.operate`.',
        params: ChatParams,
        body: ChatChangeBody,
        response: {
          201: Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })) }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const link = (await deps.channels.listLinks(request.params.channel)).find(
        (candidate) =>
          candidate.address === request.params.address && candidate.chatKind === 'private',
      );
      const user = link === undefined ? null : await deps.accounts.getUser(link.userId);
      if (user === null) {
        return reply
          .code(404)
          .send(fail('link_not_found', 'No private chat is linked at that address'));
      }
      if (!user.permissions.includes('printers.operate')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'The chat’s user lacks printers.operate'));
      }
      const shape = shapeError(request.body);
      if (shape !== null) return reply.code(400).send(fail('invalid_request', shape));
      return record(
        request.body,
        { id: user.id, name: user.username },
        user.id,
        false,
        'bot',
        reply,
      );
    },
  );
}
