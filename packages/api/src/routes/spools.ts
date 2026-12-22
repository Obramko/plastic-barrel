import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Actor,
  effectiveSettings,
  type FarmRuntime,
  type SpoolPut,
  type SpoolRefusal,
  type ToolSpoolRefusal,
} from '@plastic-barrel/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams, PrinterView, UntrackedEntrySchema } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

/** Why "spool replaced" changed nothing, as the API answers it. */
const REFUSALS: Record<SpoolRefusal, ReturnType<typeof fail>> = {
  no_filament_known: fail('no_filament_known', 'The printer has no known filament to replace'),
  no_unused_spool: fail('no_unused_spool', 'Spoolman has no unused spool of this filament left'),
  spoolman_unreachable: fail('spoolman_unreachable', 'Spoolman cannot be reached'),
};

const Grams = Type.Union([Type.Number({ minimum: 0, maximum: 100_000 }), Type.Null()]);
export const SpoolId = Type.String({
  pattern: '^[1-9][0-9]{0,15}$',
  description: "A spool's number in the farm's Spoolman.",
});
/** A refusal that names the printer the spool is on. */
export const SpoolRefused = Type.Object({
  ...ErrorBody.properties,
  printer: Type.Optional(Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() })),
});

/** The tool a spool change is about, on a printer with tool macros. */
const Tool = Type.Integer({
  minimum: 0,
  maximum: 99,
  description: 'The tool, from 0, on a printer that keeps a spool per tool in its tool macros.',
});

/** Why a tool did not take a spool change, as the API answers it. */
const TOOL_REFUSALS: Record<'no_such_tool' | ToolSpoolRefusal, ReturnType<typeof fail>> = {
  no_such_tool: fail('no_such_tool', 'The printer has no such tool'),
  tool_spool_kept: fail('tool_spool_kept', 'The tool still names its old spool'),
  tool_keeps_no_spool: fail('tool_keeps_no_spool', 'The tool macro has no spool_id variable'),
};

/** Answers a refused spool change; null when the spool was put on. */
export function sendSpoolPut(reply: FastifyReply, result: Exclude<SpoolPut, { ok: true }>) {
  if (result.reason === 'spoolman_unreachable') {
    return reply.code(503).send(REFUSALS.spoolman_unreachable);
  }
  if (!('printer' in result)) return reply.code(409).send(TOOL_REFUSALS[result.reason]);
  const error =
    result.reason === 'spool_printing'
      ? `${result.printer.name} prints from this spool`
      : `The spool is on ${result.printer.name}`;
  return reply.code(409).send({ ...fail(result.reason, error), printer: result.printer });
}

/**
 * "Spool replaced" for a printer: a new, full spool of the same filament is on it, and the farm
 * picks the spool. Answers the printer as it is now, or 404 for a printer that does not exist, 409
 * when the filament is not known or Spoolman has no unused spool, 503 when Spoolman cannot be asked.
 */
export async function replaceSpoolFor(
  deps: { farm: FarmRuntime; settings: SettingsService },
  printerId: string,
  actor: Actor,
  reply: FastifyReply,
  tool?: number,
) {
  const { fullSpoolG } = effectiveSettings(await deps.settings.farm(), {});
  const result = await deps.farm.replaceSpool(printerId, fullSpoolG, actor, tool);
  if (result === null) return reply.code(404).send(fail('printer_not_found', 'No such printer'));
  if (result.ok) return result.view as never;
  return reply
    .code(result.reason === 'spoolman_unreachable' ? 503 : 409)
    .send(REFUSALS[result.reason]);
}

/**
 * "No" to "Spool replaced?" (spec 4.5.16): the spool that ran out stays the printer's. Answers the
 * printer as it is now, 404 for a printer that does not exist, 409 `no_spool_question` when nothing
 * is asked about it.
 */
export async function keepSpoolFor(
  deps: { farm: FarmRuntime },
  printerId: string,
  reply: FastifyReply,
) {
  if (deps.farm.view(printerId) === null) {
    return reply.code(404).send(fail('printer_not_found', 'No such printer'));
  }
  if (!(await deps.farm.settleSpoolQuestion(printerId, 'spool_kept'))) {
    return reply
      .code(409)
      .send(fail('no_spool_question', 'Nothing asks whether the spool was replaced'));
  }
  return deps.farm.view(printerId) as never;
}

/**
 * The filament on a printer (scheduler spec 8, spec 4.5.5, I18): "spool replaced", and a filament
 * entered by hand for a printer without Spoolman. Nothing here sends a command to a printer.
 */
export function spoolRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    settings: SettingsService;
    externalServices: { spoolman(): Promise<unknown> };
    colours: {
      getProfile(id: string): Promise<unknown>;
      listNamed(): Promise<Array<{ id: string }>>;
    };
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];
  const NotFound = fail('printer_not_found', 'No such printer');

  api.post(
    '/api/printers/:id/spool-replaced',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Someone put a new, full spool of the same filament on the printer (spec 4.5.5). With ' +
          'Spoolman, the oldest unused spool of that filament that no other printer holds ' +
          'becomes the printer’s active spool in Spoolman, which tracks it from then on. A ' +
          'filament entered by hand counts as full: its initial weight when known, else the ' +
          'farm’s `fullSpoolG`. 409 `no_filament_known` when the printer has no Spoolman spool ' +
          'and no filament entered by hand; 409 `no_unused_spool` when Spoolman has no unused ' +
          'spool of the filament left; 503 `spoolman_unreachable` when Spoolman cannot be asked. ' +
          'With `spoolId`, that spool, the one the person put on, becomes the active spool ' +
          'instead; a spool active on another printer answers 409 `spool_on_other_printer`. On a ' +
          'printer with tool macros it is the spool of `tool`, the active one when left out: 409 ' +
          '`no_such_tool`, `tool_spool_kept` or `tool_keeps_no_spool` when the tool does not take it.',
        params: IdParams,
        body: Type.Object({ spoolId: Type.Optional(SpoolId), tool: Type.Optional(Tool) }),
        response: { 200: PrinterView, 404: ErrorBody, 409: SpoolRefused, 503: ErrorBody },
      },
      // Without a body the farm picks the spool, as before the spool picker.
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) return reply.code(404).send(NotFound);
      const { spoolId, tool } = request.body;
      if (spoolId !== undefined) {
        const put = await deps.farm.setSpool(request.params.id, spoolId, undefined, tool);
        if (put === null) return reply.code(404).send(NotFound);
        if (put.ok) return put.view as never;
        return sendSpoolPut(reply, put);
      }
      return replaceSpoolFor(
        deps,
        request.params.id,
        { userId: request.principal?.userId ?? null, via: 'web' },
        reply,
        tool,
      );
    },
  );

  api.post(
    '/api/printers/:id/spool-kept',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          '"No" to "Spool replaced?" (spec 4.5.16): a print resumed after a runout and the spool ' +
          'that ran out is still on the printer. Closes the question and changes nothing in ' +
          'Spoolman. 409 `no_spool_question` when nothing is asked about the printer. "Yes" is ' +
          '`POST /api/printers/{id}/spool-replaced`, or any other spool change.',
        params: IdParams,
        response: { 200: PrinterView, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => keepSpoolFor(deps, request.params.id, reply),
  );

  api.put(
    '/api/printers/:id/filament',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Sets the filament loaded on a printer by hand, for a farm without Spoolman (I18): ' +
          'material, colour and, when known, the grams left and a full spool’s weight. It wins ' +
          'over the Spoolman spool. `filament: null` forgets it, so the Spoolman spool applies again. ' +
          'With `spoolId` instead, that spool of the farm’s Spoolman becomes the printer’s active ' +
          'spool (M2a spec 2.9). A spool active on another printer answers 409 ' +
          '`spool_on_other_printer` with that printer, unless `takeFromPrinterId` names it: then ' +
          'that printer is left without a spool first, or 409 `spool_printing` while it heats, ' +
          'prints or is paused. On a printer with tool macros the spool goes on `tool`, the active ' +
          'one when left out, and becomes the active spool when the tool is; 409 `no_such_tool`, ' +
          '`tool_spool_kept` or `tool_keeps_no_spool` when the tool does not take it. 503 ' +
          '`spoolman_unreachable` when Spoolman cannot be asked.',
        params: IdParams,
        body: Type.Union([
          Type.Object({
            filament: Type.Union([
              Type.Object({
                material: Type.String({ minLength: 1, maxLength: 40 }),
                colour: Type.String({ minLength: 1, maxLength: 40 }),
                remainingG: Grams,
                initialG: Type.Optional(Grams),
              }),
              Type.Null(),
            ]),
          }),
          Type.Object({
            spoolId: SpoolId,
            takeFromPrinterId: Type.Optional(Type.String({ format: 'uuid' })),
            tool: Type.Optional(Tool),
          }),
        ]),
        response: { 200: PrinterView, 404: ErrorBody, 409: SpoolRefused, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      if ('spoolId' in request.body) {
        const { spoolId, takeFromPrinterId, tool } = request.body;
        const put = await deps.farm.setSpool(request.params.id, spoolId, takeFromPrinterId, tool);
        if (put === null) return reply.code(404).send(NotFound);
        if (put.ok) return put.view as never;
        return sendSpoolPut(reply, put);
      }
      const body = request.body.filament;
      const view = await deps.farm.changeFilament(
        request.params.id,
        body === null
          ? null
          : {
              material: body.material,
              colour: body.colour,
              remainingG: body.remainingG,
              initialG: body.initialG ?? null,
            },
      );
      if (view === null) return reply.code(404).send(NotFound);
      return view as never;
    },
  );

  api.put(
    '/api/printers/:id/loaded',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Unlinks the Spoolman spool from a printer (untracked filament design 5): clears its ' +
          'active spool through the printer, when it has one, and says what is loaded now. A ' +
          'printer with tool macros needs `tool`: the spool goes off that tool, in its macro and ' +
          'among the saved variables, and the others stay as they are. `empty`: nothing, so every start answers `no_filament` until a spool is ' +
          'chosen or filament is loaded. `untracked`: filament the farm does not track, any of ' +
          '`entries` (a filament profile and the named colours it may be in, none meaning any); ' +
          'on a printer already without tracking it replaces the list. Choosing a spool anywhere ' +
          'ends both. 400 `invalid_entries` for an empty list, an unknown profile or colour or a ' +
          'profile named twice; 409 `spoolman_unconfigured` without the farm’s Spoolman, ' +
          '`several_tools` for a printer that keeps a spool per tool when `tool` is left out, ' +
          '`no_such_tool` for a tool it does not have, `tool_spool_kept` when the tool still names ' +
          'its spool afterwards; 503 `spoolman_unreachable` when the spool could not be cleared. ' +
          'A refusal leaves what the farm says is loaded as it was.',
        params: IdParams,
        body: Type.Union([
          Type.Object({ kind: Type.Literal('empty'), tool: Type.Optional(Tool) }),
          Type.Object({
            kind: Type.Literal('untracked'),
            entries: Type.Array(UntrackedEntrySchema, { maxItems: 20 }),
            tool: Type.Optional(Tool),
          }),
        ]),
        response: {
          200: PrinterView,
          400: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) return reply.code(404).send(NotFound);
      if ((await deps.externalServices.spoolman()) === null) {
        return reply
          .code(409)
          .send(fail('spoolman_unconfigured', 'The farm has no Spoolman to unlink a spool from'));
      }
      const body = request.body;
      if (body.kind === 'untracked' && !(await entriesKnown(deps.colours, body.entries))) {
        return reply
          .code(400)
          .send(
            fail('invalid_entries', 'Name each known filament profile once, with known colours'),
          );
      }
      const result = await deps.farm.unlinkSpool(
        request.params.id,
        body.kind === 'empty' ? { kind: 'empty' } : { kind: 'untracked', entries: body.entries },
        body.tool,
      );
      if (result === null) return reply.code(404).send(NotFound);
      if (result.ok) return result.view as never;
      if (result.reason === 'several_tools') {
        return reply
          .code(409)
          .send(fail('several_tools', 'The printer keeps a spool per tool in its tool macros'));
      }
      if (result.reason !== 'spoolman_unreachable') {
        return reply.code(409).send(TOOL_REFUSALS[result.reason]);
      }
      return reply.code(503).send(REFUSALS.spoolman_unreachable);
    },
  );
}

/** Whether a list names at least one profile, each once, and only profiles and colours the farm has. */
async function entriesKnown(
  colours: {
    getProfile(id: string): Promise<unknown>;
    listNamed(): Promise<Array<{ id: string }>>;
  },
  entries: ReadonlyArray<{ filamentProfileId: string; namedColourIds: string[] }>,
): Promise<boolean> {
  if (entries.length === 0) return false;
  const profiles = entries.map((entry) => entry.filamentProfileId);
  if (new Set(profiles).size !== profiles.length) return false;
  const named = new Set((await colours.listNamed()).map((colour) => colour.id));
  if (entries.some((entry) => entry.namedColourIds.some((id) => !named.has(id)))) return false;
  for (const id of profiles) {
    if (!UUID.test(id) || (await colours.getProfile(id)) === null) return false;
  }
  return true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
