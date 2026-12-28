import { PRESET_COLOURS, type QueuePreset } from '@plastic-barrel/core';
import type { CatalogRuleError } from '@plastic-barrel/db';
import type { FastifyReply } from 'fastify';
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';

/**
 * The codes a route answers for a missing row and for a row in use, by what the route is about. A
 * subject without `inUse` is never refused for being in use; such a refusal stays an internal error.
 */
export interface CatalogSubject {
  notFound: ErrorCode;
  inUse?: ErrorCode;
}

/** The query of a list whose deleted entries old orders still name. */
export const IncludeDeleted = Type.Object({
  includeDeleted: Type.Optional(
    Type.Boolean({
      description: 'Also gives the deleted ones, for the names that old orders and rows show.',
    }),
  ),
});
export const Deleted = Type.Boolean({
  description:
    'Whether it was deleted: old orders keep its name, while no filament has it and no new rule takes it.',
});

/** The 409 of a colour or an effect that work still needs: the error body and where it is named. */
export function namedByRuleBody<Code extends ErrorCode>(code: Code) {
  return Type.Object({
    error: Type.String(),
    code: Type.Literal(code),
    usage: Type.Object(
      {
        order: Type.Union([
          Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }),
          Type.Null(),
        ]),
        queue: Type.Union([
          Type.Object({
            id: Type.String({ format: 'uuid' }),
            name: Type.Union([Type.String(), Type.Null()]),
            preset: Type.Union([
              Type.Unsafe<QueuePreset>({ type: 'string', enum: Object.keys(PRESET_COLOURS) }),
              Type.Null(),
            ]),
          }),
          Type.Null(),
        ]),
      },
      {
        description:
          'Where a colour rule names it: the first order in work, or the queue of a row outside orders.',
      },
    ),
  });
}

/** The status and code of a catalog change the rules refused (M2a spec 2.1 to 2.3, 3.7). */
export function sendCatalogRuleError(
  reply: FastifyReply,
  error: CatalogRuleError,
  subject: CatalogSubject,
): FastifyReply {
  switch (error.code) {
    case 'not_found':
      return reply.code(404).send(fail(subject.notFound, error.message));
    case 'in_use':
      if (subject.inUse === undefined) throw error;
      return reply.code(409).send(fail(subject.inUse, error.message));
    case 'name_taken':
      return reply.code(409).send(fail('name_taken', error.message));
    case 'last_role':
    case 'mixed_combination':
    case 'material_mismatch':
      return reply.code(409).send(fail(error.code, error.message));
    case 'unknown_printer_profile':
      return reply.code(400).send(fail('unknown_profile', error.message));
    case 'unnamed_role':
    case 'role_mismatch':
    case 'duplicate_part':
    case 'same_part':
    case 'archived_part':
    case 'unknown_part':
    case 'unknown_customer':
    case 'unknown_filament':
    case 'role_unmapped':
    case 'unknown_slot':
    case 'no_yields':
    case 'service_yields':
    case 'foreign_profile':
      return reply.code(400).send(fail(error.code, error.message));
  }
}
