import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { CommandDesk } from '../commands/desk.ts';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

export const ProposalSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  revision: Type.Integer({
    description: 'Grows with every change. A choice counts only for the revision it was shown in.',
  }),
  state: Type.Union(
    [
      Type.Literal('asking'),
      Type.Literal('ready'),
      Type.Literal('running'),
      Type.Literal('waiting'),
      Type.Literal('done'),
      Type.Literal('failed'),
      Type.Literal('cancelled'),
      Type.Literal('expired'),
    ],
    {
      description:
        '`asking` a question, `ready` for its button, `running`, `waiting` for the printer to take a command, `done`, `failed`, `cancelled` by the person, `expired`.',
    },
  ),
  text: Type.String({ description: 'The question, the card or the result, in lines.' }),
  rows: Type.Array(
    Type.Array(
      Type.Object({
        choice: Type.String({ description: 'What an answer sends back.' }),
        label: Type.String(),
        recommended: Type.Boolean({ description: 'The answer the farm would give itself.' }),
        tone: Type.Union([Type.Literal('danger'), Type.Null()], {
          description: '`danger` for a step that cannot be taken back.',
        }),
      }),
    ),
    { description: 'The buttons, row by row; none when nothing is left to answer.' },
  ),
  awaits: Type.Union([Type.Literal('number'), Type.Literal('name'), Type.Null()], {
    description: 'What the person’s next message answers, once they chose to type; null otherwise.',
  }),
});

const PROPOSAL_NOT_FOUND = fail('proposal_not_found', 'This chat has no such proposal');

/** What a linked chat's person answers to what the farm proposed (bot commands spec). */
export function proposalRoutes(
  app: FastifyInstance,
  deps: { desk: CommandDesk; channels: ChannelRepository; accounts: AccountRepository },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['channels'];

  api.post(
    '/api/channel-links/:channel/:address/proposals/:id/answers',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags,
        description:
          'A channel extension passes on a pressed button or a typed answer of the person of a private chat, and gets the proposal as it is then. Pressing the button of a card does what it says, once and with the person’s permissions as they are at the press; they need `commands.give`. An answer to an older revision changes nothing. A typed text is read only while a question is open. 404 `proposal_not_found` for a proposal of another person or chat.',
        params: Type.Object({
          ...ChatParams.properties,
          id: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        body: Type.Union([
          Type.Object({ revision: Type.Integer({ minimum: 0 }), choice: Type.String() }),
          Type.Object({ text: Type.String({ minLength: 1, maxLength: 1000, pattern: '\\S' }) }),
        ]),
        response: {
          200: Type.Object({
            ...ProposalSchema.properties,
            taken: Type.Boolean({
              description:
                'Whether the answer was one to this proposal. A typed text that was not is a message of its own.',
            }),
          }),
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { params, query, body } = request;
      const user = await linkedChatUser(deps, params, reply, 'commands.give', query.actor);
      if (user === null) return reply;
      const { channel, address, id } = params;
      const view = await deps.desk.answer(id, { userId: user.userId, channel, address }, body);
      return view ?? reply.code(404).send(PROPOSAL_NOT_FOUND);
    },
  );

  api.get(
    '/api/channel-links/:channel/proposals',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags,
        description:
          'The proposals of a channel that changed after `since` without an answer of the person, oldest first: a printer took a pause that waited, or a print left paused is asked about once more. A channel edits the message that shows one, or sends a message when none does.',
        params: Type.Object({ channel: ChatParams.properties.channel }),
        querystring: Type.Object({ since: DateTime }),
        response: {
          200: Type.Object({
            proposals: Type.Array(
              Type.Object({
                ...ProposalSchema.properties,
                address: Type.String({ description: 'The chat of the person who asked.' }),
                at: DateTime,
              }),
            ),
          }),
        },
      },
    },
    async ({ params, query }) => ({
      proposals: await deps.desk.news(params.channel, new Date(query.since)),
    }),
  );
}
