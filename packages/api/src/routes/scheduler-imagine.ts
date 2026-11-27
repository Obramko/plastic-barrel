import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { OutsideSchedulerRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import type { Imagined } from '../imagined.ts';
import { RequestInputSchema, requestInputOut } from '../scheduler-request-input.ts';

const Sentence = Type.String({ minLength: 1, maxLength: 400 });

/** Imagined situations an outside scheduler answers for the forecast (rethink spec 11.6i). */
export function schedulerImagineRoutes(
  app: FastifyInstance,
  deps: {
    outsideSchedulers: Pick<OutsideSchedulerRepository, 'list'>;
    imagined: Imagined;
    seen(schedulerId: string): void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['scheduler'];
  const callerOf = async (tokenId: string | null) =>
    tokenId === null
      ? null
      : ((await deps.outsideSchedulers.list()).find((one) => one.tokenId === tokenId)?.id ?? null);

  api.get(
    '/api/scheduler/imagine/:batchId',
    {
      config: { permission: 'scheduler.decide' },
      schema: {
        tags,
        description:
          'A batch of imagined situations for the calling token’s scheduler (rethink spec 11.6i): ' +
          'moments of the forecast where a printer reaches one of its queues, each with a key and ' +
          'the input as a decision request has it. The stream announces a batch as ' +
          '`scheduler_imagine`. 404 `batch_not_found` once the batch has ended or is another’s.',
        params: Type.Object({ batchId: Type.String() }),
        response: {
          200: Type.Object({
            situations: Type.Array(
              Type.Object({
                key: Type.String({ description: 'Names the situation in the answer.' }),
                at: Type.String({ format: 'date-time' }),
                printerId: Type.String(),
                input: RequestInputSchema,
              }),
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const schedulerId = await callerOf(request.principal?.tokenId ?? null);
      const batch =
        schedulerId === null ? null : deps.imagined.batch(request.params.batchId, schedulerId);
      if (schedulerId === null || batch === null) {
        return reply.code(404).send(fail('batch_not_found', 'No such batch for this scheduler'));
      }
      deps.seen(schedulerId);
      return {
        situations: await Promise.all(
          batch.situations.map(async (one) => ({
            key: one.key,
            at: one.at.toISOString(),
            printerId: one.printerId,
            input: await requestInputOut(one.input, batch.snapshot),
          })),
        ),
      };
    },
  );

  api.post(
    '/api/scheduler/imagine/:batchId',
    {
      config: { permission: 'scheduler.decide' },
      schema: {
        tags,
        description:
          'Answers situations of a batch, as a decision request is answered: a row and a plate, or ' +
          'nothing. The forecast plays them; nothing starts. Answers to a batch that ended count ' +
          'for nothing (`taken` 0).',
        params: Type.Object({ batchId: Type.String() }),
        body: Type.Object({
          answers: Type.Array(
            Type.Union([
              Type.Object({
                key: Type.String(),
                kind: Type.Literal('start'),
                rowId: Type.String(),
                plateId: Type.String(),
                sentence: Sentence,
              }),
              Type.Object({
                key: Type.String(),
                kind: Type.Literal('nothing'),
                sentence: Sentence,
              }),
            ]),
            { maxItems: 500 },
          ),
        }),
        response: { 200: Type.Object({ taken: Type.Integer() }), 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const schedulerId = await callerOf(request.principal?.tokenId ?? null);
      if (schedulerId === null) {
        return reply
          .code(409)
          .send(fail('scheduler_not_registered', 'Register this token as a scheduler first'));
      }
      deps.seen(schedulerId);
      return {
        taken: deps.imagined.answer(request.params.batchId, schedulerId, request.body.answers),
      };
    },
  );
}
