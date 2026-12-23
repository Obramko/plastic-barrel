import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  CHANGE_PRESSES,
  CHANGE_STEPS,
  type ChangePress,
  type ChangeStep,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import type { FilamentChanges } from '../filament-change.ts';
import { type FilamentSuggestionDeps, suggestFilament } from '../filament-suggestion.ts';
import { actorOf, answerFailure } from './printer-control.ts';
import { SpoolRowSchema } from './spool-list.ts';
import { SpoolId } from './spools.ts';

const tags = ['filament change'];
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });
const Uuid = Type.String({ format: 'uuid' });
const Tool = Type.Integer({ minimum: 0, maximum: 31, description: 'The head, from 0.' });
/** Below it no plastic melts; above it no hot end of the farm goes. */
const TempC = Type.Number({ minimum: 150, maximum: 500 });
const Answers = {
  204: Type.Null(),
  403: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  502: ErrorBody,
};
const Choice = Type.Object({
  spoolId: SpoolId,
  takeFromPrinterId: Type.Optional(
    Type.String({
      format: 'uuid',
      description: 'The printer the spool is on now; it is left without a spool.',
    }),
  ),
});
const ChoiceText =
  '409 `spool_not_found` when Spoolman lists no such spool; `spool_on_other_printer`, `spool_printing`, `spoolman_unreachable`, `no_such_tool`, `tool_spool_kept` and `tool_keeps_no_spool` as `PUT /api/printers/{id}/filament` answers them.';

/**
 * The guided filament change (filament change design). The step stands in the printer's view as
 * `filamentChange`; these routes begin a change, take what a person does, and end it.
 */
export function filamentChangeRoutes(
  app: FastifyInstance,
  deps: { filamentChange: FilamentChanges; suggestion: FilamentSuggestionDeps },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const { filamentChange: changes } = deps;

  api.get(
    '/api/printers/:id/filament-change/suggestion',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What to put in when the filament of the printer changes: the head, a spool of the farm’s Spoolman that no printer has, why that one, and the nozzle temperature. In a pause at a planned change the filament of the next slot; on an idle printer filament for the first plate in its queues that does not take what is loaded; otherwise more of the filament it has. Without `tool`, the head that needs filament.',
        params: IdParams,
        querystring: Type.Object({ tool: Type.Optional(Tool) }),
        response: {
          200: Type.Object({
            tool: Tool,
            tools: Type.Array(Type.Integer(), {
              description:
                'The heads a change may be about: only the active one when the load or unload macro names no tool.',
            }),
            reason: Nullable(
              Type.Union(
                [
                  Type.Literal('next_slot'),
                  Type.Literal('next_plate'),
                  Type.Literal('same_filament'),
                ],
                {
                  description:
                    '`next_slot`: the paused print changes to it; `next_plate`: `plate` needs it; `same_filament`: it is what the printer has. Null when nothing says which filament is needed.',
                },
              ),
            ),
            plate: Nullable(Type.Object({ id: Uuid, name: Type.String() })),
            profileId: Nullable(Uuid),
            needsG: Nullable(
              Type.Number({
                description:
                  'What the plate takes of `spool` on this printer, in grams; the slicer’s grams without a spool, null when unknown.',
              }),
            ),
            spool: Nullable(SpoolRowSchema),
            tempC: Nullable(
              Type.Number({
                description:
                  'The hotter of the last print on that head and the file the filament is for, in °C; null when neither says.',
              }),
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const suggestion = await suggestFilament(deps.suggestion, id, request.query.tool);
      return suggestion ?? reply.code(404).send(fail('printer_not_found', 'No such printer'));
    },
  );

  api.post(
    '/api/printers/:id/filament-change',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description:
          'Begins a filament change: the printer heats and unloads, or, when the farm knows it holds no filament, waits for the new one at once. It answers when the change has begun; the printer’s view tells how it goes. With `spool` null the spool is chosen later. No print starts on the printer until the change ends (`filament_change_open`). 409 `filament_change_open` when one is under way, `no_binding` or `macro_missing` without a load or unload macro, `unknown_tool` for a head the macros cannot take, and the refusals of `POST /api/printers/{id}/maintenance/load_filament`. 409 `spool_not_found` when Spoolman lists no such spool. The first action takes an auto printer to manual.',
        params: IdParams,
        body: Type.Object({ tool: Tool, tempC: TempC, spool: Nullable(Choice) }),
        response: Answers,
      },
    },
    async (request, reply) => {
      try {
        await changes.begin(request.params.id, request.body, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/filament-change/press',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description:
          'What the person at the printer did or wants next: `pulled` (the old filament is out), `unload` (unload once more), `load` (the new filament is in, load it), `clean` (it runs clean), `feed` (feed 50 mm more) or `retry` (it did not load; put it in again). `step` is the step the person saw: 409 `change_moved_on` when the change has left it, when the step does not take the press, or while the printer works. 409 `no_filament_change` when none is under way. What the printer does goes on after the answer.',
        params: IdParams,
        body: Type.Object({
          press: Type.Unsafe<ChangePress>({ type: 'string', enum: [...CHANGE_PRESSES] }),
          step: Type.Unsafe<ChangeStep>({ type: 'string', enum: [...CHANGE_STEPS] }),
        }),
        response: Answers,
      },
    },
    async (request, reply) => {
      try {
        await changes.press(request.params.id, request.body, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/printers/:id/filament-change/spool',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description: `Says which spool goes in, or went in; at the step \`done\` the farm writes it down at once. \`manual\` is filament entered by hand, on a farm without Spoolman, and only at \`done\` (409 \`change_moved_on\` before it). 409 \`no_filament_change\` when no change is under way. ${ChoiceText}`,
        params: IdParams,
        body: Type.Union([
          Choice,
          Type.Object({
            manual: Type.Object({
              material: Type.String({ minLength: 1, maxLength: 40 }),
              colour: Type.String({ minLength: 1, maxLength: 40 }),
              remainingG: Nullable(Type.Number({ minimum: 0 })),
              initialG: Type.Optional(Nullable(Type.Number({ minimum: 0 }))),
            }),
          }),
        ]),
        response: Answers,
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { body } = request;
      try {
        if ('manual' in body) {
          await changes.enter(id, { ...body.manual, initialG: body.manual.initialG ?? null });
        } else await changes.choose(id, body);
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/filament-change/finish',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description:
          'Ends a change once the farm knows what is on the printer (409 `spool_not_recorded` before that). With `backToAuto` the printer returns to auto, which needs `printers.operate` too. 409 `no_filament_change` when none is under way.',
        params: IdParams,
        body: Type.Object({ backToAuto: Type.Boolean() }),
        response: Answers,
      },
    },
    async (request, reply) => {
      const { backToAuto } = request.body;
      if (backToAuto && request.principal?.permissions.has('printers.operate') !== true) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Returning a printer to auto needs printers.operate'));
      }
      try {
        await changes.finish(request.params.id, backToAuto, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.delete(
    '/api/printers/:id/filament-change',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description:
          'Stops a filament change where it stands. On an idle printer the nozzle goes off, and when the old filament is out and the new one is not written down the printer is marked empty, so nothing starts on it. In a pause the nozzle returns to the temperature it had. While the printer works the stop waits for it: the view then says `stopping`. 409 `no_filament_change` when none is under way; 409 `spoolman_unreachable` or `tool_spool_kept` when the old spool cannot be taken off, and the change then stays.',
        params: IdParams,
        response: Answers,
      },
    },
    async (request, reply) => {
      try {
        await changes.end(request.params.id, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );
}
