import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { OutsideSchedulerRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import type { OutsideRequests } from '../outside-requests.ts';
import type { PlayerRuntime } from '../player-runtime.ts';
import {
  type CandidateChecks,
  RequestInputSchema,
  requestInputOut,
} from '../scheduler-request-input.ts';

const Id = Type.String({ minLength: 1, maxLength: 64 });
const Sentence = Type.String({
  minLength: 1,
  maxLength: 400,
  description: 'The decision in one sentence for people (rethink spec 12.1), shown as it comes.',
});

const AnswerSchema = Type.Union([
  Type.Object({
    printerId: Id,
    kind: Type.Literal('start'),
    rowId: Id,
    plateId: Id,
    sentence: Sentence,
  }),
  Type.Object({ printerId: Id, kind: Type.Literal('nothing'), sentence: Sentence }),
]);

export interface SchedulerRequestDeps {
  outsideSchedulers: Pick<OutsideSchedulerRepository, 'list'>;
  outside: OutsideRequests;
  player: () => Pick<PlayerRuntime, 'answer'>;
  checks: CandidateChecks;
  /** Notes that a scheduler read its request. */
  seen(schedulerId: string): void;
}

/** The decision requests of outside schedulers and their answers (rethink spec 11.6d, 11.6f). */
export function schedulerRequestRoutes(app: FastifyInstance, deps: SchedulerRequestDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];

  /** The outside scheduler the calling token answers for; null with a reply sent. */
  async function caller(request: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    const tokenId = request.principal?.tokenId ?? null;
    const mine = (await deps.outsideSchedulers.list()).find((one) => one.tokenId === tokenId);
    if (tokenId === null || mine === undefined) {
      await reply
        .code(409)
        .send(fail('scheduler_not_registered', 'Register this token as a scheduler first'));
      return null;
    }
    return mine.id;
  }

  api.get(
    '/api/scheduler/request',
    {
      config: { permission: 'scheduler.decide' },
      schema: {
        tags,
        description:
          'The decision request open for the calling token’s scheduler, with its input as data ' +
          '(rethink spec 11.6d, 11.6e), or `request: null` when no printer waits for it. The event ' +
          'stream announces each new request as `scheduler_request`; a scheduler that polls or ' +
          'restarts reads it here. 409 `scheduler_not_registered` for a token that registered none.',
        response: {
          200: Type.Object({
            request: Type.Union([
              Type.Object({
                id: Type.String(),
                at: Type.String({ format: 'date-time' }),
                printerIds: Type.Array(Type.String()),
                input: RequestInputSchema,
              }),
              Type.Null(),
            ]),
          }),
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const schedulerId = await caller(request, reply);
      if (schedulerId === null) return reply;
      deps.seen(schedulerId);
      const open = deps.outside.current(schedulerId);
      if (open === null) return { request: null };
      return {
        request: {
          id: open.id,
          at: open.at.toISOString(),
          printerIds: open.printers.map((printer) => printer.printerId),
          input: await requestInputOut(open.input, open.snapshot, deps.checks),
        },
      };
    },
  );

  api.post(
    '/api/scheduler/decisions',
    {
      config: { permission: 'scheduler.decide' },
      schema: {
        tags,
        description:
          'Answers the calling token’s scheduler’s request for some or all of its printers ' +
          '(rethink spec 11.6f): a row and a plate of a queue the printer was handed, or nothing. ' +
          'The server checks each on the farm as it is now, logs it, and starts it, holds it for a ' +
          'person to confirm, or drops it with the reason. Nothing sends the printer on to its next ' +
          'queue. An answer for a printer that waits no more is dropped as `not_waiting`. The ' +
          'request stays open for the printers not answered.',
        body: Type.Object({
          requestId: Type.String({ description: 'The request answered, for the log.' }),
          decisions: Type.Array(AnswerSchema, { minItems: 1, maxItems: 200 }),
        }),
        response: {
          200: Type.Object({
            outcomes: Type.Array(
              Type.Object({
                printerId: Type.String(),
                outcome: Type.Union([
                  Type.Literal('started'),
                  Type.Literal('waiting'),
                  Type.Literal('dropped'),
                  Type.Literal('walked_on'),
                ]),
                reason: Type.Union([Type.String(), Type.Null()], {
                  description:
                    'Why it was dropped: `off`, `not_waiting`, `wrong_queue`, `row_gone`, ' +
                    '`row_mismatch`, `row_done`, `row_closed`, `no_fit`, `colour`, ' +
                    '`print_blocked`, `conditions`, or a start check’s code.',
                }),
              }),
            ),
          }),
          400: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const schedulerId = await caller(request, reply);
      if (schedulerId === null) return reply;
      const outcomes = await deps.player().answer(schedulerId, request.body.decisions);
      return { outcomes };
    },
  );
}
