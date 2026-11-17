import type { BookRuleError } from '@plastic-barrel/core';
import type { FastifyReply } from 'fastify';
import { type ErrorCode, fail } from '../errors.ts';

/** The status and code of an order book change the rules refused (M2a spec section 3). */
export function sendBookRuleError(
  reply: FastifyReply,
  error: BookRuleError,
  notFound: ErrorCode,
): FastifyReply {
  const answer = (status: number, code: ErrorCode) =>
    reply.code(status).send(fail(code, error.message));
  switch (error.code) {
    case 'not_found':
      return answer(404, notFound);
    case 'batch_not_found':
      return answer(404, 'batch_not_found');
    case 'below_closed':
      return answer(409, 'below_closed');
    case 'stock_off':
      return answer(409, 'stock_off');
    case 'closed':
      return answer(409, 'batch_closed');
    case 'not_active':
      return answer(409, 'order_not_active');
    case 'below_zero':
      return answer(409, 'below_zero');
    case 'duplicate_colour':
      return answer(400, 'duplicate_colour');
    case 'archived':
      return answer(400, 'archived_target');
    case 'invalid_rule':
      return answer(400, 'invalid_rule');
  }
}
