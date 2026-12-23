import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmHooks, MAX_TEAM_NAME, MAX_TEAM_PEOPLE } from '@plastic-barrel/core';
import { type TeamRecord, type TeamRepository, TeamRuleError } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams, TeamSchema } from '../schemas.ts';
import { announceQueues } from './queues.ts';

const Id = Type.String({ format: 'uuid' });

const TeamWithQueues = Type.Object({
  ...TeamSchema.properties,
  queues: Type.Array(
    Type.Object({
      id: Id,
      name: Type.Union([Type.String(), Type.Null()]),
      preset: Type.Union([
        Type.Literal('manual'),
        Type.Literal('day'),
        Type.Literal('night'),
        Type.Literal('rest'),
        Type.Null(),
      ]),
      owner: Type.Object({
        kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
        id: Id,
      }),
      ownerName: Type.String({ description: 'The name of the queue’s location or printer.' }),
    }),
    {
      description:
        'The queues whose conditions name the team; empty for a reader with neither `queues.view` nor `teams.manage`.',
    },
  ),
});

const TeamBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: MAX_TEAM_NAME }),
  userIds: Type.Array(Id, { minItems: 1, maxItems: MAX_TEAM_PEOPLE }),
});

const STATUS: Record<TeamRuleError['code'], number> = {
  team_not_found: 404,
  team_exists: 409,
  bad_team: 400,
};

/** Teams of people that queue conditions name (teams spec). */
export function teamRoutes(
  app: FastifyInstance,
  deps: {
    teams: TeamRepository;
    hooks: FarmHooks;
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['teams'];
  const announce = (ids: Iterable<string>) => announceQueues(deps.hooks, ids, deps.onHookError);

  /** Runs `work`, answering a refused rule with its code. */
  async function guarded<T>(
    reply: FastifyReply,
    work: () => Promise<T>,
  ): Promise<T | FastifyReply> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof TeamRuleError)) throw error;
      return reply.code(STATUS[error.code]).send(fail(error.code, error.message));
    }
  }

  const seen = (request: FastifyRequest, team: TeamRecord): TeamRecord => {
    const held = request.principal?.permissions;
    const queues = held?.has('queues.view') || held?.has('teams.manage');
    return queues ? team : { ...team, queues: [] };
  };

  api.get(
    '/api/teams',
    {
      config: { permission: ['presence.view', 'queues.view'] },
      schema: {
        tags,
        description:
          'The teams by name, each with its people and the queues whose conditions name it.',
        response: { 200: Type.Array(TeamWithQueues) },
      },
    },
    async (request) => (await deps.teams.list()).map((team) => seen(request, team)),
  );

  api.post(
    '/api/teams',
    {
      config: { permission: 'teams.manage' },
      schema: {
        tags,
        description: 'Makes a team. 409 `team_exists` for a name another team has, in any case.',
        body: TeamBody,
        response: { 201: TeamWithQueues, 400: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      guarded(reply, async () => reply.code(201).send(await deps.teams.create(request.body))),
  );

  api.patch(
    '/api/teams/:id',
    {
      config: { permission: 'teams.manage' },
      schema: {
        tags,
        description:
          'Renames a team or changes its people; what is left out stays. The queues that name it follow at once. 404 `team_not_found`, 409 `team_exists`.',
        params: IdParams,
        body: Type.Partial(TeamBody),
        response: { 200: TeamWithQueues, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) =>
      guarded(reply, async () => {
        const team = await deps.teams.update(request.params.id, request.body);
        await announce(team.queues.map((queue) => queue.id));
        return team;
      }),
  );

  api.delete(
    '/api/teams/:id',
    {
      config: { permission: 'teams.manage' },
      schema: {
        tags,
        description:
          'Deletes a team and writes its people into every condition that named it, so the queues decide as before. 404 `team_not_found`.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) =>
      guarded(reply, async () => {
        await announce(await deps.teams.delete(request.params.id));
        return reply.code(204).send(null);
      }),
  );
}
