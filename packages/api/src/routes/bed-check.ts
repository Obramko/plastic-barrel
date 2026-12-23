import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { BedHolds } from '../bed-holds.ts';
import { fail } from '../errors.ts';
import { ErrorBody, PrinterView } from '../schemas.ts';
import { NO_STORE } from './cameras.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const Picture = Type.Unsafe<Buffer>({ type: 'string', format: 'binary' });

/**
 * A start held because the camera saw something on the bed (empty bed check spec): the picture it
 * rests on, and a chat's word that the bed is empty.
 */
export function bedCheckRoutes(
  app: FastifyInstance,
  deps: {
    farm: Pick<FarmRuntime, 'view' | 'clearNeedsCheck'>;
    channels: ChannelRepository;
    accounts: AccountRepository;
    bedHolds: BedHolds;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/printers/:id/bed-check/picture',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags: ['printers'],
        description:
          'The camera picture that made the farm hold its start on this printer, turned upright, ' +
          'while the printer needs a check for `bed_not_empty`. `Last-Modified` says when it was ' +
          'taken. 404 `bed_picture_not_found` when there is none: the check was confirmed, or the ' +
          'server started again since.',
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        produces: ['image/jpeg'],
        response: { 200: Picture, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const picture = deps.bedHolds.picture(request.params.id);
      if (picture === null) {
        return reply
          .code(404)
          .send(fail('bed_picture_not_found', 'No start is held with a picture of the bed'));
      }
      return reply
        .header('cache-control', NO_STORE)
        .header('last-modified', picture.takenAt.toUTCString())
        .type(picture.type)
        .send(Buffer.from(picture.data));
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/printers/:printerId/bed-empty',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension says the bed of a printer is empty, for a linked private chat: the ' +
          'chat’s user confirms the check as `POST /api/printers/needs-check/clear` does, only ' +
          'while the printer needs it for `bed_not_empty`. 409 `check_not_waiting` otherwise, and ' +
          'nothing changes. 404 for a chat that is not a linked private chat (a group is not one ' +
          'person) or an unknown printer, 403 when the chat’s user lacks `printers.operate`.',
        params: Type.Object({
          ...ChatParams.properties,
          printerId: Type.String({ format: 'uuid' }),
        }),
        querystring: ActorQuery,
        response: { 200: PrinterView, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(
        deps,
        request.params,
        reply,
        'printers.operate',
        request.query.actor,
      );
      if (user === null) return reply;
      const { printerId } = request.params;
      const printer = deps.farm.view(printerId);
      if (printer === null) {
        return reply.code(404).send(fail('printer_not_found', 'Printer not found'));
      }
      if (printer.needsCheck?.reason !== 'bed_not_empty') {
        return reply
          .code(409)
          .send(fail('check_not_waiting', 'The printer does not wait for this answer'));
      }
      const [view] = await deps.farm.clearNeedsCheck([printerId], {
        userId: user.userId,
        via: 'bot',
      });
      return view ?? reply.code(404).send(fail('printer_not_found', 'Printer not found'));
    },
  );
}
