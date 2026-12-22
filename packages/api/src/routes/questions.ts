import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { effectiveSettings, type Language, QUESTION_MAX } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type, { type Static } from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { fail } from '../errors.ts';
import type { QuestionDesk, QuestionResult } from '../questions/desk.ts';
import { ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';
import { groupChatSettings } from './chat-settings.ts';

const Body = Type.Object({
  question: Type.String({ minLength: 1, maxLength: QUESTION_MAX, pattern: '\\S' }),
  subject: Type.Optional(
    Type.Object(
      {
        type: Type.Union([Type.Literal('printer'), Type.Literal('print_run')]),
        id: Type.String({ format: 'uuid' }),
      },
      { description: 'The printer or the print the question is asked about.' },
    ),
  ),
});

const Page = Type.Object({
  title: Type.String({ description: 'The title of a page of the documentation.' }),
  heading: Type.String({ description: 'The heading of the section the answer comes from.' }),
  path: Type.String({ description: 'Its address on this server, under `/docs`.' }),
});

const Answer = Type.Object({
  outcome: Type.Union(
    [
      Type.Literal('answered'),
      Type.Literal('unknown'),
      Type.Literal('off_topic'),
      Type.Literal('farm_off'),
      Type.Literal('docs_off'),
      Type.Literal('not_used'),
      Type.Literal('secret'),
      Type.Literal('limit'),
      Type.Literal('failed'),
    ],
    {
      description:
        '`answered`; `unknown`: the farm’s data and documentation do not hold the answer; `off_topic`: the question is about something else; `farm_off` and `docs_off`: this kind of question is switched off; `not_used`: both kinds are; `secret`: the question holds a password link or an access token, so the AI did not get it; `limit`: too many questions, see `retryAt`; `failed`: the AI gave no answer, see `reason`.',
    },
  ),
  answer: Type.Union([Type.String(), Type.Null()], {
    description: 'The answer from the farm’s data or its documentation, as plain text.',
  }),
  advice: Type.Union([Type.String(), Type.Null()], {
    description:
      'General advice on 3D printing that rests on no data of the farm. Show it apart from `answer` and say so.',
  }),
  pages: Type.Array(Page, {
    description:
      'Where in the documentation the answer is, at most two; with `docs_off`, where to look.',
  }),
  retryAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'With `limit`: when the person may ask again.',
  }),
  reason: Type.Union(
    [
      Type.Literal('timeout'),
      Type.Literal('rate_limited'),
      Type.Literal('key_rejected'),
      Type.Literal('refused'),
      Type.Literal('unreachable'),
      Type.Literal('bad_answer'),
      Type.Null(),
    ],
    { description: 'With `failed`: what went wrong at the AI provider.' },
  ),
});

function answerOut(result: QuestionResult): Static<typeof Answer> {
  return {
    outcome: result.outcome,
    answer: 'answer' in result ? result.answer : null,
    advice: 'advice' in result ? result.advice : null,
    pages: 'pages' in result ? result.pages : [],
    retryAt: 'retryAt' in result ? result.retryAt.toISOString() : null,
    reason: 'reason' in result ? result.reason : null,
  };
}

/** A signal that aborts when the answer closes before it was sent: nobody waits for it any more. */
function goneAway(reply: FastifyReply): AbortSignal {
  const closed = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) closed.abort();
  });
  return closed.signal;
}

const SUBJECT_NOT_FOUND = fail('subject_not_found', 'No such printer or print');

/** Questions in plain words about the farm and its documentation (ask-the-farm spec, "API"). */
export function questionRoutes(
  app: FastifyInstance,
  deps: {
    desk: QuestionDesk;
    settings: SettingsService;
    channels: ChannelRepository;
    accounts: AccountRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['questions'];

  api.get(
    '/api/questions',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Which questions the farm answers: the name of the AI connection that answers questions about the farm and about its documentation, null for a kind that is switched off.',
        response: {
          200: Type.Object({
            farm: Type.Union([Type.String(), Type.Null()]),
            docs: Type.Union([Type.String(), Type.Null()]),
          }),
        },
      },
    },
    async () => {
      const { farm, docs } = await deps.desk.serving();
      return { farm: farm?.name ?? null, docs: docs?.name ?? null };
    },
  );

  api.post(
    '/api/questions',
    {
      config: { permission: 'questions.ask' },
      schema: {
        tags,
        description:
          'Answers a question about the farm or how to use the manager, in the person’s language. It only answers and never changes anything at the farm. The answer holds only what the person may read. The AI gets the question, the person’s last three questions of ten minutes, and the part of the farm’s data the question needs. It can take up to a minute. 404 `subject_not_found` when the person may not see the subject.',
        body: Body,
        response: { 200: Answer, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const person = request.principal as Principal;
      const { language, timeZone } = await deps.settings.effective(person.userId);
      const result = await deps.desk.ask({
        person,
        locationId: null,
        language,
        timeZone,
        place: 'app',
        question: request.body.question.trim(),
        subject: request.body.subject ?? null,
        signal: goneAway(reply),
      });
      return result === null ? reply.code(404).send(SUBJECT_NOT_FOUND) : answerOut(result);
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/questions',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension asks for the person of a chat what `POST /api/questions` answers; the person needs `questions.ask`. In a group (`actor` names the person) the answer holds only what both the person and the user who linked the group may read, and only the location the group follows, since everyone in it reads the answer; it is in the farm’s language and time zone, as every message of a group.',
        params: ChatParams,
        querystring: ActorQuery,
        body: Body,
        response: { 200: Answer, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { params, query, body } = request;
      const user = await linkedChatUser(deps, params, reply, 'questions.ask', query.actor);
      if (user === null) return reply;
      const chat = await deps.channels.getLink(params.channel, params.address);
      const group = chat?.chatKind === 'group' ? chat : null;
      const linker = group === null ? null : await deps.accounts.getUser(group.userId);
      const shared = group === null ? null : new Set(linker?.permissions ?? []);
      const permissions = user.permissions.filter((one) => shared === null || shared.has(one));
      const { language, timeZone }: { language: Language; timeZone: string } =
        group === null
          ? await deps.settings.effective(user.userId)
          : effectiveSettings(await deps.settings.farm(), {});
      const result = await deps.desk.ask({
        person: {
          userId: user.userId,
          username: user.username,
          roles: [],
          permissions: new Set(permissions),
          via: 'session',
          tokenName: null,
          tokenId: null,
          sessionHash: null,
          kiosk: null,
        },
        locationId: group === null ? null : groupChatSettings(group.settings).locationId,
        language,
        timeZone,
        place: `${params.channel}/${params.address}`,
        question: body.question.trim(),
        subject: body.subject ?? null,
        signal: goneAway(reply),
      });
      return result === null ? reply.code(404).send(SUBJECT_NOT_FOUND) : answerOut(result);
    },
  );
}
