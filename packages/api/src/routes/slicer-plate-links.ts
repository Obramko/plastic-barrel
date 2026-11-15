import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type {
  AccountRepository,
  PlateRepository,
  SlicerPlateLinkRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { usernames } from './uploads.ts';

const LinkSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  projectName: Type.String({ description: 'The slicer project’s name.' }),
  plateKey: Type.String({
    description: 'The plate within the project: its name in the slicer, or its number as `#1`.',
  }),
  madeByName: Type.Union([Type.String(), Type.Null()], {
    description: 'Who made or last moved the link; null when that account is gone.',
  }),
  updatedAt: Type.String({ format: 'date-time' }),
});

/**
 * The links of slicer plates to a farm plate, shown on the plate page and removed there (OrcaSlicer
 * plugin design, release 2).
 */
export function slicerPlateLinkRoutes(
  app: FastifyInstance,
  deps: {
    slicerLinks: Pick<SlicerPlateLinkRepository, 'listByPlate' | 'remove'>;
    plates: Pick<PlateRepository, 'get'>;
    accounts: AccountRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];

  api.get(
    '/api/plates/:id/slicer-links',
    {
      config: { permission: 'catalog.view' },
      schema: {
        tags,
        description:
          'The slicer plates linked to the plate: a send of one of them through a slicer address of the plate’s profile goes to this plate. Oldest first.',
        params: IdParams,
        response: { 200: Type.Array(LinkSchema), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.plates.get(request.params.id)) === null) {
        return reply.code(404).send(fail('plate_not_found', 'No such plate'));
      }
      const names = await usernames(deps.accounts);
      return (await deps.slicerLinks.listByPlate(request.params.id)).map((link) => ({
        id: link.id,
        projectName: link.projectName,
        plateKey: link.plateKey,
        madeByName: link.madeBy === null ? null : (names.get(link.madeBy) ?? null),
        updatedAt: link.updatedAt.toISOString(),
      }));
    },
  );

  api.delete(
    '/api/slicer-plate-links/:id',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        description:
          'Removes a link of a slicer plate: its next send asks again where it goes. 404 when there is no such link.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.slicerLinks.remove(request.params.id))) {
        return reply.code(404).send(fail('not_found', 'No such slicer plate link'));
      }
      return reply.code(204).send(null);
    },
  );
}
