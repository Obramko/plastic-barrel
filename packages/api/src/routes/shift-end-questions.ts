import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { effectiveSettings, type FarmRuntime, zoneOf } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import type { ShiftEndEntry, ShiftEndQuestions, ShiftEndReply } from '../shift-end-questions.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const NoQuestion = fail('question_not_found', 'No question until when is open there today');

const Printer = Type.Object({ id: Type.String(), name: Type.String() });

const QuestionSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  kind: Type.Union([Type.Literal('shift_end'), Type.Literal('off_shift')], {
    description:
      '`shift_end`: until when a person on shift stays. `off_shift`: "Are you at the farm? Until ' +
      'when?" for a person who cleared a plate or confirmed a check outside their presence ' +
      '(shift-end spec 9); its choices leave out `E`, which is when they acted, and "Don’t ask ' +
      'today" reads as "Leaving now".',
  }),
  location: Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }),
  severalLocations: Type.Boolean({ description: 'The farm has more than one location.' }),
  timeZone: Type.String({ description: 'The location’s time zone, for showing the times.' }),
  earliestEnd: Type.Union([DateTime, Type.Null()], {
    description:
      'When the location would be left if the person left at their own end (`E`); null once ' +
      'the end is no longer open.',
  }),
  latestEnd: Type.Union([DateTime, Type.Null()]),
  choices: Type.Array(
    Type.Object({
      until: DateTime,
      printers: Type.Array(Printer, {
        description: 'The printers of the visit that ends then; empty for `E`.',
      }),
    }),
    {
      description:
        'The times offered, in order; for `shift_end` the first is `E` (shift-end spec 6).',
    },
  ),
  waitsUntil: Type.Union([DateTime, Type.Null()], {
    description:
      'Until when printers wait for the answer. No scheduler waits for it now, so it is always ' +
      'null; the field stays for the scheduler that comes next.',
  }),
  waiting: Type.Array(Printer, {
    description:
      'The printers that wait for the answer; always empty now, as `waitsUntil` is null.',
  }),
  askedAt: Type.Union([DateTime, Type.Null()], {
    description: 'When a chat last asked; null while only the app shows the question.',
  }),
  asks: Type.Integer({ minimum: 0 }),
  answer: Type.Union([
    Type.Literal('time'),
    Type.Literal('unknown'),
    Type.Literal('stop_today'),
    Type.Null(),
  ]),
  answeredAt: Type.Union([DateTime, Type.Null()]),
  answeredVia: Type.Union([Type.Literal('web'), Type.Literal('bot'), Type.Null()]),
  answeredUntil: Type.Union([DateTime, Type.Null()]),
  outcome: Type.Union(
    [
      Type.Object({
        at: DateTime,
        plannedFor: DateTime,
        started: Type.Boolean({
          description: 'True when the scheduler starts prints itself, false when it only plans.',
        }),
        printers: Type.Array(
          Type.Object({
            printerId: Type.String(),
            printerName: Type.String(),
            plateName: Type.Union([Type.String(), Type.Null()]),
            endsAt: Type.Union([DateTime, Type.Null()]),
          }),
        ),
      }),
      Type.Null(),
    ],
    {
      description:
        'What the scheduler planned when the wait of the last ask ran out with no answer ' +
        '(shift-end spec 5.4); null otherwise. No scheduler waits now, so only a question asked ' +
        'before the old one went can have it.',
    },
  ),
});

const AnswerBody = Type.Object(
  {
    locationId: Type.String({ format: 'uuid' }),
    answer: Type.Union(
      [Type.Literal('time'), Type.Literal('unknown'), Type.Literal('stop_today')],
      {
        description:
          '`time` says until when the person stays (`until`), `unknown` is "Don’t know yet", ' +
          '`stop_today` is "Don’t ask today".',
      },
    ),
    until: Type.Optional(Type.String({ format: 'date-time' })),
  },
  { additionalProperties: false },
);

function replyOf(body: Static<typeof AnswerBody>): ShiftEndReply | string {
  if (body.answer === 'time') {
    if (body.until === undefined) return '`time` takes `until`';
    return { kind: 'time', until: new Date(body.until) };
  }
  if (body.until !== undefined) return `\`${body.answer}\` takes no \`until\``;
  return { kind: body.answer };
}

/**
 * The question until when a person on site stays (shift-end spec 8): the person's own open
 * questions for the app, the asked ones as a feed for channel extensions, and the answers from both.
 */
export function shiftEndQuestionRoutes(
  app: FastifyInstance,
  deps: {
    shiftEnds: ShiftEndQuestions;
    farm: Pick<FarmRuntime, 'locations' | 'views'>;
    accounts: AccountRepository;
    channels: ChannelRepository;
    settings: SettingsService;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  async function out(entry: ShiftEndEntry): Promise<Static<typeof QuestionSchema>> {
    const locations = deps.farm.locations();
    const location = locations.find((candidate) => candidate.id === entry.row.locationId);
    const farmZone = effectiveSettings(await deps.settings.farm(), {}).timeZone;
    const names = new Map(deps.farm.views().map((view) => [view.id, view.name]));
    const printer = (id: string) => ({ id, name: names.get(id) ?? id });
    const { row, view } = entry;
    return {
      id: row.id,
      kind: view?.kind ?? 'shift_end',
      location: { id: row.locationId, name: location?.name ?? '' },
      severalLocations: locations.length > 1,
      timeZone: location === undefined ? farmZone : zoneOf(location, farmZone),
      earliestEnd: view?.earliestEnd ?? null,
      latestEnd: view?.latestEnd ?? null,
      choices: (view?.choices ?? []).map((choice) => ({
        until: choice.until,
        printers: choice.printerIds.map(printer),
      })),
      // Nothing waits for the answer, not even after a wait the old scheduler set before it went.
      waitsUntil: null,
      waiting: [],
      askedAt: row.askedAt,
      asks: row.asks,
      answer: row.answer,
      answeredAt: row.answeredAt,
      answeredVia: row.answeredVia,
      answeredUntil: row.answeredUntil,
      outcome: row.outcome,
    };
  }

  api.get(
    '/api/presence/shift-end',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags: ['presence'],
        description:
          'Your open questions until when you stay today (shift-end spec 8.1): one per location ' +
          'where your shift has a flexible end that is not known yet and the farm has times to ' +
          'offer. Empty when there is none.',
        response: { 200: Type.Object({ questions: Type.Array(QuestionSchema) }) },
      },
    },
    async (request) => {
      const entries = deps.shiftEnds.open(request.principal?.userId ?? '');
      return { questions: await Promise.all(entries.map(out)) };
    },
  );

  api.post(
    '/api/presence/shift-end/answer',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags: ['presence'],
        description:
          'Answers your question until when at a location (shift-end spec 7). A time is said as ' +
          '`stay_until` and closes the question for the day, as does `stop_today`; `unknown` lets ' +
          'a chat ask again later. 404 when you have no question there today.',
        body: AnswerBody,
        response: { 204: Type.Null(), 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const answer = replyOf(request.body);
      if (typeof answer === 'string') return reply.code(400).send(fail('invalid_request', answer));
      const found = await deps.shiftEnds.answer(
        request.principal?.userId ?? '',
        request.body.locationId,
        answer,
        'web',
      );
      if (!found) return reply.code(404).send(NoQuestion);
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/channel-links/shift-end-questions',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'The questions until when that a chat asked today, for each linked private chat of a ' +
          'channel whose user has one (shift-end spec 8.2): in every state, so the extension can ' +
          'send a question once per `askedAt` and edit it when it is answered.',
        querystring: Type.Object({ channel: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }) }),
        response: {
          200: Type.Array(
            Type.Object({
              channel: Type.String(),
              address: Type.String(),
              language: Type.String(),
              question: QuestionSchema,
            }),
          ),
        },
      },
    },
    async (request) => {
      const asked = deps.shiftEnds.asked();
      const feed = [];
      for (const link of await deps.channels.listLinks(request.query.channel)) {
        if (link.chatKind !== 'private') continue;
        const mine = asked.filter((entry) => entry.row.userId === link.userId);
        if (mine.length === 0) continue;
        const language = (await deps.settings.effective(link.userId)).language;
        for (const entry of mine) {
          feed.push({
            channel: link.channel,
            address: link.address,
            language,
            question: await out(entry),
          });
        }
      }
      return feed;
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/shift-end',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension passes on the answer of a linked private chat’s user to their ' +
          'question until when, with the same body and meaning as ' +
          '`POST /api/presence/shift-end/answer`. 404 for a chat that is not a linked private ' +
          'chat, or a person with no question there today.',
        params: ChatParams,
        querystring: ActorQuery,
        body: AnswerBody,
        response: { 204: Type.Null(), 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const link = await linkedChatUser(deps, request.params, reply, null, request.query.actor);
      if (link === null) return reply;
      const answer = replyOf(request.body);
      if (typeof answer === 'string') return reply.code(400).send(fail('invalid_request', answer));
      const found = await deps.shiftEnds.answer(
        link.userId,
        request.body.locationId,
        answer,
        'bot',
      );
      if (!found) return reply.code(404).send(NoQuestion);
      return reply.code(204).send(null);
    },
  );
}
