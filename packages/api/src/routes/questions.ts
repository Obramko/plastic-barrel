import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  effectiveSettings,
  type Language,
  type PromptImage,
  QUESTION_MAX,
  withoutJpegMetadata,
} from '@plastic-barrel/core';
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
import { ProposalSchema } from './proposals.ts';

/** The largest photo a question carries, and the request it fits in, as base64 with the question. */
const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
const BODY_MAX_BYTES = Math.ceil(PHOTO_MAX_BYTES / 3) * 4 + 16 * 1024;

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
  photo: Type.Optional(
    Type.String({
      minLength: 1,
      pattern: '^[A-Za-z0-9+/]+={0,2}$',
      description:
        'A photo that goes with the question: a JPEG of at most 3 MB as base64. The farm removes where and when it was taken, sends it to the AI with this question only and keeps no copy. See `photos` of `GET /api/questions`.',
    }),
  ),
});

/** The longest text a command takes from what the person forwarded. */
export const FORWARDED_MAX = 4000;

const ChatBody = Type.Object({
  ...Body.properties,
  forwarded: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: FORWARDED_MAX,
      pattern: '\\S',
      description:
        'A text of somebody else the person forwarded or quoted with their message: data for what they ask, never a request of its own. The farm keeps no copy.',
    }),
  ),
  takesProposals: Type.Optional(
    Type.Boolean({
      description:
        'The chat can show proposals with their buttons. Without it a message that wants something done is answered in words, as a question.',
    }),
  ),
  onlyForwarded: Type.Optional(
    Type.Boolean({
      description:
        'The question itself is a forwarded text with no words of the person. It is then never a command.',
    }),
  ),
});

const Page = Type.Object({
  title: Type.String({ description: 'The title of a page of the documentation.' }),
  heading: Type.String({ description: 'The heading of the section the answer comes from.' }),
  path: Type.String({ description: 'Its address on this server, under `/docs`.' }),
});

const Span = Type.Object({
  text: Type.String(),
  bold: Type.Boolean({ description: 'The name of a button, a field or a page.' }),
  path: Type.Union([Type.String(), Type.Null()], {
    description:
      'Where the words link to on this server: a section of the documentation or a page of the app. Null for words without a link.',
  }),
});

const Part = Type.Union([
  Type.Object({
    kind: Type.Union([Type.Literal('paragraph'), Type.Literal('heading'), Type.Literal('bullet')]),
    spans: Type.Array(Span),
  }),
  Type.Object({
    kind: Type.Literal('step'),
    number: Type.Integer({ minimum: 1 }),
    spans: Type.Array(Span),
  }),
  Type.Object({
    kind: Type.Literal('picture'),
    picture: Type.Object({
      path: Type.String({
        description:
          'The address of the picture on this server: a screenshot under `/docs`, or a picture of a plate or a part under `/api`, which needs the same sign-in as any picture of the farm. A PNG, a JPEG or a WebP.',
      }),
      alt: Type.String({
        description:
          'What the picture shows: for one of the farm, the name of the plate or the part.',
      }),
      width: Type.Union([Type.Integer(), Type.Null()], {
        description: 'Null, as the height, for a picture of the farm, whose size it does not keep.',
      }),
      height: Type.Union([Type.Integer(), Type.Null()]),
    }),
  }),
]);

const CameraSeen = Type.Object({
  printer: Type.String({ description: 'The name of the printer.' }),
  image: Type.Union([Type.String(), Type.Null()], {
    description:
      'The picture itself as a `data:` address, the way up the app shows the camera. It never changes: no address gives it again. Null without a picture, see `failure`.',
  }),
  width: Type.Union([Type.Integer(), Type.Null()], {
    description: 'Null, as the height, when the picture does not say.',
  }),
  height: Type.Union([Type.Integer(), Type.Null()]),
  takenAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  failure: Type.Union([Type.Literal('no_camera'), Type.Literal('no_answer'), Type.Null()], {
    description:
      '`no_camera`: the printer has no camera that is on, gives pictures and is not hidden in its settings; `no_answer`: the camera gave no picture.',
  }),
});

const OUTCOMES =
  '`answered`; `unknown`: the farm’s data and documentation do not hold the answer; `off_topic`: the question is about something else; `farm_off` and `docs_off`: this kind of question is switched off; `not_used`: both kinds are; `secret`: the question holds a password link or an access token, so the AI did not get it; `limit`: too many questions, see `retryAt`; `failed`: the AI gave no answer, see `reason`.';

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
      description: OUTCOMES,
    },
  ),
  answer: Type.Union([Type.String(), Type.Null()], {
    description:
      'The answer from the farm’s data or its documentation, as plain text with line breaks. A client that shows only text needs nothing else.',
  }),
  answerParts: Type.Array(Part, {
    description:
      '`answer` again, in lines and with its look: headings, steps, bold words, links and pictures, at most two: screenshots of the documentation, and what the farm has of the plate or the part the answer is about. Empty without an answer.',
  }),
  advice: Type.Union([Type.String(), Type.Null()], {
    description:
      'General advice on 3D printing that rests on no data of the farm, as plain text. Show it apart from `answer` and say so.',
  }),
  adviceParts: Type.Array(Part, {
    description: '`advice` again, in lines and with its look. It has no links and no pictures.',
  }),
  cameras: Type.Array(CameraSeen, {
    description:
      'What the cameras of printers saw as the question was answered, at most two, only when the person asked to see a printer. Say when each was taken, and in words why one shows nothing. It may come with `answer` null. The AI gets none of these pictures.',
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

/** What a chat gets: an answer, or what the farm proposes to do. */
const InChatAnswer = Type.Object({
  ...Answer.properties,
  outcome: Type.Union([...Answer.properties.outcome.anyOf, Type.Literal('proposed')], {
    description: `${OUTCOMES} \`proposed\`: the message is a command, see \`proposals\`; without any, \`answer\` says why.`,
  }),
  proposals: Type.Array(ProposalSchema, {
    description:
      'With `proposed`: what the farm would do, each as a question or a card with its buttons. Nothing is done before the person presses one; send that to `POST /api/channel-links/{channel}/{address}/proposals/{id}/answers`.',
  }),
  needsForwarded: Type.Boolean({
    description:
      'With `proposed`: the message points at a text of somebody else that did not come with it. Ask again with it in `forwarded` once the person forwards it.',
  }),
});

type Shown = Exclude<QuestionResult, { outcome: 'may_not_ask' }>;

function answerOut(result: Exclude<Shown, { outcome: 'proposed' }>): Static<typeof Answer> {
  return {
    outcome: result.outcome,
    answer: 'answer' in result ? result.answer : null,
    answerParts: 'answerParts' in result ? result.answerParts : [],
    advice: 'advice' in result ? result.advice : null,
    adviceParts: 'adviceParts' in result ? result.adviceParts : [],
    cameras:
      'cameras' in result
        ? result.cameras.map((one) => ({ ...one, takenAt: one.takenAt?.toISOString() ?? null }))
        : [],
    pages: 'pages' in result ? result.pages : [],
    retryAt: 'retryAt' in result ? result.retryAt.toISOString() : null,
    reason: 'reason' in result ? result.reason : null,
  };
}

function inChatOut(result: Shown): Static<typeof InChatAnswer> {
  if (result.outcome !== 'proposed') {
    return { ...answerOut(result), proposals: [], needsForwarded: false };
  }
  const { outcome, text, proposals, needsForwarded } = result;
  return {
    ...answerOut({ outcome: 'unknown' }),
    outcome,
    answer: text,
    proposals,
    needsForwarded,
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

const MAY_NOT_ASK = fail('missing_permission', 'The chat’s user lacks questions.ask');

const PHOTO_CODES =
  '400 `photo_not_jpeg`; 409 `photos_not_allowed` when the farm does not allow photos in questions, `photos_not_supported` when its AI connection takes none; 413 for a photo over 3 MB.';

/** The photo of a question, ready to send; or null when the reply already says why it cannot go. */
async function photoOf(
  desk: QuestionDesk,
  encoded: string | undefined,
  reply: FastifyReply,
): Promise<{ photo: PromptImage | null } | null> {
  if (encoded === undefined) return { photo: null };
  const photos = await desk.photos();
  if (photos === 'not_allowed') {
    reply.code(409).send(fail('photos_not_allowed', 'The farm allows no photos in questions'));
    return null;
  }
  if (photos === 'not_supported') {
    reply.code(409).send(fail('photos_not_supported', 'The AI connection takes no photos'));
    return null;
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > PHOTO_MAX_BYTES) {
    reply.code(413).send(fail('photo_too_large', 'The photo is larger than 3 MB'));
    return null;
  }
  const data = withoutJpegMetadata(bytes);
  if (data === null) {
    reply.code(400).send(fail('photo_not_jpeg', 'The photo is not a JPEG'));
    return null;
  }
  return { photo: { type: 'image/jpeg', data } };
}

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
            photos: Type.Boolean({
              description:
                'Whether a question may carry a photo now: the farm allows it and the connection for questions about the farm accepts images.',
            }),
          }),
        },
      },
    },
    async () => {
      const [{ farm, docs }, photos] = await Promise.all([deps.desk.serving(), deps.desk.photos()]);
      return {
        farm: farm?.name ?? null,
        docs: docs?.name ?? null,
        photos: photos === 'allowed',
      };
    },
  );

  api.post(
    '/api/questions',
    {
      config: { permission: 'questions.ask' },
      bodyLimit: BODY_MAX_BYTES,
      schema: {
        tags,
        description:
          'Answers a question about the farm or how to use the manager, in the person’s language. It only answers and never changes anything at the farm. The answer holds only what the person may read. The AI gets the question, the person’s last three questions of ten minutes, and the part of the farm’s data the question needs. It can take up to a minute. 404 `subject_not_found` when the person may not see the subject. ' +
          PHOTO_CODES,
        body: Body,
        response: { 200: Answer, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody, 413: ErrorBody },
      },
    },
    async (request, reply) => {
      const person = request.principal as Principal;
      const attached = await photoOf(deps.desk, request.body.photo, reply);
      if (attached === null) return reply;
      const { language, timeZone } = await deps.settings.effective(person.userId);
      const result = await deps.desk.ask({
        person,
        locationId: null,
        language,
        timeZone,
        place: 'app',
        question: request.body.question.trim(),
        subject: request.body.subject ?? null,
        ...attached,
        chat: null,
        forwarded: null,
        signal: goneAway(reply),
      });
      if (result === null) return reply.code(404).send(SUBJECT_NOT_FOUND);
      // Only a chat gives commands, and only there may a person be linked without the permission.
      if (result.outcome === 'may_not_ask' || result.outcome === 'proposed') {
        throw new Error(`A question in the app came to ${result.outcome}`);
      }
      return answerOut(result);
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/questions',
    {
      config: { permission: 'channels.link' },
      bodyLimit: BODY_MAX_BYTES,
      schema: {
        tags: ['channels'],
        description:
          'A channel extension asks for the person of a chat what `POST /api/questions` answers; the person needs `questions.ask`, or `commands.give` for a command. While the farm has an AI connection for commands, a message that wants something done comes back as `proposed`; commands are taken in private chats only. In a group (`actor` names the person) the answer holds only what both the person and the user who linked the group may read, and only the location the group follows, since everyone in it reads the answer; it is in the farm’s language and time zone, as every message of a group. ' +
          PHOTO_CODES,
        params: ChatParams,
        querystring: ActorQuery,
        body: ChatBody,
        response: {
          200: InChatAnswer,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          413: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { params, query, body } = request;
      const user = await linkedChatUser(deps, params, reply, null, query.actor);
      if (user === null) return reply;
      const attached = await photoOf(deps.desk, body.photo, reply);
      if (attached === null) return reply;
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
        ...attached,
        chat: {
          channel: params.channel,
          address: params.address,
          group: group !== null,
          mayAsk: user.permissions.includes('questions.ask'),
          mayCommand: user.permissions.includes('commands.give'),
          takesCommands: body.takesProposals === true && body.onlyForwarded !== true,
        },
        forwarded: body.forwarded?.trim() ?? null,
        signal: goneAway(reply),
      });
      if (result === null) return reply.code(404).send(SUBJECT_NOT_FOUND);
      if (result.outcome === 'may_not_ask') return reply.code(403).send(MAY_NOT_ASK);
      return inChatOut(result);
    },
  );
}
