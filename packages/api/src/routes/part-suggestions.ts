import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type PartHint, type PartQuestion, unknownObjects } from '@plastic-barrel/core';
import type { PlateUploadRepository, ProductRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { goneAway } from '../gone-away.ts';
import { knownSince, type PlateMatchingDeps, readPlateMatching } from '../plate-matching.ts';
import { ErrorBody, IdParams } from '../schemas.ts';

/** How asking the AI about a file's objects went. */
export type PartAiOutcome =
  | { state: 'not_used' }
  | { state: 'answered'; connection: string; hints: PartHint[] }
  | { state: 'failed'; connection: string; reason: string };

/**
 * Asks the AI connection that serves part suggestions, if the farm picked one, with what the farm
 * lets it send. It must give up by itself within its limit and when `signal` aborts.
 */
export type AskPartAi = (question: PartQuestion, signal: AbortSignal) => Promise<PartAiOutcome>;

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const SuggestionsBody = Type.Object({
  ai: Type.Object({
    state: Type.Union(
      [Type.Literal('not_used'), Type.Literal('answered'), Type.Literal('failed')],
      {
        description:
          '`not_used`: nothing was sent, since no connection serves part suggestions or the farm knows every object.',
      },
    ),
    connection: Nullable(
      Type.String({ description: 'The name of the AI connection that was asked.' }),
    ),
    reason: Nullable(
      Type.String({
        description:
          'Why the AI did not answer: `timeout`, `rate_limited`, `key_rejected`, `refused`, `unreachable` or `bad_answer`.',
      }),
    ),
  }),
  suggestions: Type.Array(
    Type.Object({
      objects: Type.Array(Type.String(), {
        description: 'The objects of the file it is about, as the file names them.',
      }),
      kind: Type.Union(
        [
          Type.Literal('part'),
          Type.Literal('new_part'),
          Type.Literal('not_a_part'),
          Type.Literal('none'),
        ],
        { description: '`none`: the AI was asked and had no usable answer.' },
      ),
      partId: Nullable(Type.String({ format: 'uuid', description: 'For `part`.' })),
      newPartName: Nullable(Type.String({ description: 'For `new_part`.' })),
    }),
    {
      description: 'One entry for each object name the farm does not know; guesses, never applied.',
    },
  ),
});

function hintOut(hint: PartHint) {
  return {
    objects: hint.objects,
    kind: hint.kind,
    partId: hint.kind === 'part' ? hint.partId : null,
    newPartName: hint.kind === 'new_part' ? hint.newPartName : null,
  };
}

/** The AI's guesses which part each object of a waiting file is (part suggestions spec). */
export function partSuggestionRoutes(
  app: FastifyInstance,
  deps: PlateMatchingDeps & {
    uploads: Pick<PlateUploadRepository, 'get' | 'lastFileNames'>;
    products: Pick<ProductRepository, 'list'>;
    askAi: AskPartAi;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.post(
    '/api/uploads/:id/part-suggestions',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags: ['uploads'],
        description:
          'Asks the AI connection that serves part suggestions which part each object of a waiting or one-off upload is, for the objects the farm does not know; it waits for the answer up to 60 s. The answer is guesses for a person: nothing changes until the upload is confirmed. 409 `upload_decided` for an upload confirmed or discarded already.',
        params: IdParams,
        response: { 200: SuggestionsBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const upload = await deps.uploads.get(request.params.id);
      if (upload === null) return reply.code(404).send(fail('upload_not_found', 'No such upload'));
      if (upload.state !== 'waiting' && upload.state !== 'one_off') {
        return reply
          .code(409)
          .send(fail('upload_decided', `The upload is ${upload.state} already`));
      }
      const signal = goneAway(reply);
      const matching = await readPlateMatching(deps);
      const objects = unknownObjects(knownSince(upload.proposal.objectMap, matching));
      let outcome: PartAiOutcome = { state: 'not_used' };
      if (objects.length > 0) {
        const products = await deps.products.list({ archived: false });
        outcome = await deps.askAi(
          {
            fileName: upload.originalName,
            objects,
            parts: matching.parts.map((part) => ({
              id: part.id,
              name: part.name,
              products: products
                .filter((product) => product.lines.some((line) => line.partId === part.id))
                .map((product) => product.name),
            })),
            confirmed: matching.plates.flatMap((plate) => matching.candidate(plate).objects),
          },
          signal,
        );
      }
      return {
        ai: {
          state: outcome.state,
          connection: outcome.state === 'not_used' ? null : outcome.connection,
          reason: outcome.state === 'failed' ? outcome.reason : null,
        },
        suggestions: outcome.state === 'answered' ? outcome.hints.map(hintOut) : [],
      };
    },
  );
}
