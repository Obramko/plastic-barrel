import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmRuntime, heatersOffRefusal } from '@plastic-barrel/core';
import type { AccountRepository, ChannelRepository, PrintRunRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { type PrinterStarts, StartConflict } from '../print-start.ts';
import { ControlFailed, ControlRefused, type PrinterControl } from '../printer-control.ts';
import { ErrorBody, PrinterView } from '../schemas.ts';
import { ActorQuery, ChatParams, linkedChatUser } from './chat-person.ts';

const PrinterParams = Type.Object({
  ...ChatParams.properties,
  printerId: Type.String({ format: 'uuid' }),
});

/**
 * What a linked chat's person does to a printer from a button under a notification (printer control
 * spec 11): return it to a mode, and switch off what a printer with no print left on. Each acts as
 * the person the private chat is linked to, with their permissions; a group is not one person.
 */
export function channelControlRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    runs: Pick<PrintRunRepository, 'open'>;
    channels: ChannelRepository;
    accounts: AccountRepository;
    printStarts: PrinterStarts;
    printerControl: PrinterControl;
    writesAllowed: (printerId: string) => Promise<boolean>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.put(
    '/api/channel-links/:channel/:address/printers/:printerId/mode',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension changes a printer’s mode for a linked private chat, such as “Back to auto” under the reminder of a printer left in manual (`manual_left`): the chat’s user does what `PUT /api/printers/{id}/mode` does. 404 for a chat that is not a linked private chat or a printer that does not exist, 403 when the chat’s user lacks `printers.operate`.',
        params: PrinterParams,
        querystring: ActorQuery,
        body: Type.Object({
          mode: Type.Union([
            Type.Literal('auto'),
            Type.Literal('manual'),
            Type.Literal('out_of_service'),
          ]),
        }),
        response: { 200: PrinterView, 403: ErrorBody, 404: ErrorBody },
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
      if (deps.farm.view(printerId) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      return deps.farm.setMode(printerId, request.body.mode);
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/printers/:printerId/switch-off',
    {
      config: { permission: 'channels.link' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension switches off what a printer with no print left on, for a linked private chat (the button under a `left_on` warning, printer control spec 11.1): every heater when one has a target, the motors when they are powered. The printer’s mode stays. Answers 204, also when nothing was on. 404 for a chat that is not a linked private chat or a printer that does not exist, 403 when the chat’s user lacks `printers.operate`; 409 `printing`, `paused`, `start_in_progress`, `offline` or `print_writes_off` when the printer does not take it now; 502 `command_failed` when the printer refused.',
        params: PrinterParams,
        querystring: ActorQuery,
        response: {
          204: Type.Null(),
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          502: ErrorBody,
        },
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
      const view = deps.farm.view(printerId);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      if (!(await deps.writesAllowed(printerId))) {
        return reply
          .code(409)
          .send(fail('print_writes_off', 'This server may not write to this printer'));
      }
      const heat = heatersOffRefusal(view, (await deps.runs.open(printerId)) !== null);
      if (heat !== null && heat !== 'not_heating') {
        return reply.code(409).send(fail(heat, `Refused: ${heat}`));
      }
      try {
        if (heat === null) {
          await deps.printStarts.heatersOff(printerId, user.username, {
            userId: user.userId,
            via: 'bot',
          });
        }
        if (view.snapshot.steppersEnabled === true) {
          await deps.printerControl.motorsOff(
            printerId,
            { userId: user.userId, name: user.username, via: 'bot' },
            false,
          );
        }
      } catch (error) {
        if (error instanceof StartConflict) {
          return reply.code(409).send(fail('start_in_progress', error.message));
        }
        if (error instanceof ControlRefused) {
          const code = error.code === 'printer_not_found' ? 404 : 409;
          return reply.code(code).send(fail(error.code, error.message));
        }
        if (error instanceof ControlFailed) {
          return reply.code(502).send(fail('command_failed', error.message));
        }
        request.log.error({ err: error, printerId }, 'Switching a printer off from a chat failed');
        return reply.code(502).send(fail('command_failed', 'The printer did not take the command'));
      }
      return reply.code(204).send(null);
    },
  );
}
