import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  BABYSTEP_STEPS_MM,
  CONSOLE_LINE_MAX,
  CONTROL_ACTIONS,
  type ControlActor,
  type FarmRuntime,
  FORCE_MOVE_STEPS_MM,
  MOVE_STEPS_MM,
} from '@plastic-barrel/core';
import type { PrintRunRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { ErrorBody, type ErrorCode, fail } from '../errors.ts';
import { ControlFailed, ControlRefused, type PrinterControl } from '../printer-control.ts';

const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });
const MACRO_NAME = Type.String({ pattern: '^[A-Za-z0-9_]{1,64}$' });
const MAINTENANCE = [
  'load_filament',
  'unload_filament',
  'level',
  'bed_mesh',
  'screws_tilt',
  'cold_pull',
] as const;
const NoContent = {
  204: Type.Null(),
  403: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  502: ErrorBody,
};

/** What a pause or a cancel answers when Klipper has not answered it within a few seconds. */
const Queued = {
  ...NoContent,
  202: Type.Object({
    code: Type.Literal('waiting_for_klipper'),
    message: Type.String(),
  }),
};

const QueuedText =
  'Klipper runs it only after the command in progress, such as a bed mesh: when the printer has not answered within five seconds, the answer is 202 `waiting_for_klipper`, the action goes on and `queuedAction` of the printer’s view shows it until Klipper takes it. Meanwhile other actions answer 409 `action_waiting`; the emergency stop and a firmware restart still go, and end the wait.';

const RefusalText =
  '409 with the refusal when the printer does not take the action now: `offline`, `not_ready`, ' +
  '`start_in_progress` (a start holds the printer), `action_in_progress` (another action does), ' +
  '`action_waiting` (a pause or a cancel waits for Klipper), `stop_in_progress` (an emergency stop ' +
  'or a restart is ending what it cut off), `needs_check`, `printing`, ' +
  '`paused` or `no_print` (`GET /api/printers/{id}/control` tells them in advance). ' +
  '502 `command_failed` when ' +
  'the printer refused the command or did not answer; `error` holds its answer and the printer log ' +
  'records it. The first control or maintenance action on an idle printer in auto switches it to ' +
  'manual (spec 3.1).';

const Binding = Type.Union([
  Type.Null(),
  Type.Object({
    command: Type.String(),
    tempParam: Type.Union([Type.String(), Type.Null()]),
    toolParam: Type.Union([Type.String(), Type.Null()]),
    from: Type.Union([Type.Literal('setting'), Type.Literal('printer')], {
      description:
        '`setting` when the catalogue binds it, `printer` for the printer’s own command.',
    }),
    present: Type.Boolean({ description: 'Whether the printer has the command.' }),
  }),
]);

const ScrewsTilt = Type.Object({
  screws: Type.Array(Type.Object({ id: Type.String(), x: Type.Number(), y: Type.Number() }), {
    description:
      'The screws in Klipper’s order, the first the base, each with Klipper’s id (`screw1`) and where the nozzle stands to probe over it, in mm. Empty when the printer’s config does not list them.',
  }),
  thread: Type.String({ description: 'Klipper’s `screw_thread`, such as `CW-M3`.' }),
  bed: Type.Union(
    [
      Type.Object({
        minX: Type.Number(),
        minY: Type.Number(),
        maxX: Type.Number(),
        maxY: Type.Number(),
      }),
      Type.Null(),
    ],
    { description: 'The bed from the X and Y axis limits, in mm; null when unknown.' },
  ),
  toleranceMm: Type.Number({
    description:
      'The resolved `screwsToleranceMm`: a screw this close to the base counts as level.',
  }),
  run: Type.Union(
    [
      Type.Object({
        stage: Type.Union([
          Type.Literal('heating'),
          Type.Literal('homing'),
          Type.Literal('measuring'),
        ]),
        bedC: Type.Number({ description: 'The bed temperature it heats to; 0 when it does not.' }),
        screw: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()], {
          description:
            'The screw the probe is at, from 1, counted from the probe’s lines on the console; null before it measures.',
        }),
        of: Type.Integer({ minimum: 0, description: 'How many screws; 0 when unknown.' }),
      }),
      Type.Null(),
    ],
    { description: 'The measurement under way; null when none.' },
  ),
  last: Type.Union(
    [
      Type.Object({
        at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
          description:
            'When the last `screws_measured` entry was logged; null when the farm logged none.',
        }),
        bedC: Type.Union([Type.Number(), Type.Null()], {
          description:
            'The bed temperature of that entry, 0 when the bed was not heated; null when unknown.',
        }),
        out: Type.Integer({ minimum: 0, description: 'How many screws are out of tolerance.' }),
        of: Type.Integer({
          minimum: 0,
          description: 'How many screws are measured against the base.',
        }),
        screws: Type.Array(
          Type.Object({
            id: Type.String(),
            z: Type.Number({ description: 'The probed height, in mm.' }),
            sign: Type.Union([Type.Literal('CW'), Type.Literal('CCW')]),
            adjust: Type.String({ description: 'Klipper’s turn, `HH:MM`.' }),
            base: Type.Boolean(),
            state: Type.Union([Type.Literal('base'), Type.Literal('level'), Type.Literal('turn')]),
            diffMm: Type.Number({
              description:
                'The height above the base screw’s, in mm; above 0 the bed is higher here.',
            }),
          }),
        ),
      }),
      Type.Null(),
    ],
    {
      description:
        'The last measurement Klipper holds (until it restarts), judged against the tolerance by height, not by Klipper’s turns; null when it holds none.',
    },
  ),
});

const ForceMoveBlock = Type.Union([
  Type.Null(),
  Type.Literal('two_heads'),
  Type.Literal('several_motors'),
  Type.Literal('unknown_kinematics'),
]);

const ControlBody = Type.Object({
  actions: Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()]), {
    description: `For every action (${CONTROL_ACTIONS.map((a) => `\`${a}\``).join(', ')}) null when the printer takes it now, else the refusal code it would answer. \`save_config\` answers \`nothing_to_save\` while Klipper holds no change and no Z offset waits.`,
  }),
  bindings: Type.Object(
    Object.fromEntries(MAINTENANCE.map((action) => [action, Binding])) as Record<
      (typeof MAINTENANCE)[number],
      typeof Binding
    >,
    {
      description:
        'What each maintenance action runs: the catalogue’s binding, else the printer’s own command, else null (no button). A null `cold_pull` leads a person through the farm’s steps (heat to `coldPull.hotC`, push, cool to `coldPull.coldC`, pull), made of heater targets.',
    },
  ),
  spoolTempsC: Type.Record(Type.String(), Type.Number(), {
    description:
      'The nozzle temperature of the last print on each tool, by tool number: what loading and unloading use when no temperature is given. A tool without one needs the temperature typed.',
  }),
  spoolBedC: Type.Union([Type.Number(), Type.Null()], {
    description:
      'The first-layer bed temperature of the last print, in °C: the quick value a client offers for the bed. Null when unknown.',
  }),
  unsavedZOffsetMm: Type.Number({
    description:
      'The Z offset the printer runs with that its config does not hold, such as babysteps; 0 when none.',
  }),
  savePending: Type.Boolean({
    description: 'Whether Klipper holds a configuration change that saving would write.',
  }),
  tools: Type.Integer({ minimum: 0 }),
  fans: Type.Array(
    Type.Object({
      id: Type.String({
        description:
          'The Klipper object: `fan` for the part cooling fan, `fan_generic NAME` for the others.',
      }),
      kind: Type.Union([Type.Literal('part'), Type.Literal('generic')]),
      speedPct: Type.Integer({ minimum: 0, maximum: 100 }),
    }),
    {
      description:
        'The fans a person may set (`PUT …/fans/{fan}`), with their speed now in per cent; fans Klipper runs by itself (heater, controller and temperature fans) are not listed. Empty while the printer cannot be asked.',
    },
  ),
  autoFans: Type.Array(Type.String(), {
    description:
      'The fans Klipper runs by itself (`heater_fan hotend`, `controller_fan board`, `temperature_fan chamber`), by their object names, for a client to name; nobody sets them. Empty without any.',
  }),
  position: Type.Union(
    [Type.Object({ X: Type.Number(), Y: Type.Number(), Z: Type.Number() }), Type.Null()],
    {
      description:
        'Where the toolhead is, in millimetres; null until every axis is homed and while the printer cannot be asked.',
    },
  ),
  homedAxes: Type.String({
    description: 'The axes Klipper has homed, such as `xyz`; empty when none or unknown.',
  }),
  forceMove: Type.Union(
    [
      Type.Object({
        enabled: Type.Boolean({
          description:
            'Whether Klipper has the command: `enable_force_move: True` in `[force_move]` of the printer’s config.',
        }),
        axes: Type.Object({ X: ForceMoveBlock, Y: ForceMoveBlock, Z: ForceMoveBlock }),
      }),
      Type.Null(),
    ],
    {
      description:
        'Whether an axis that is not homed can move (`POST …/force-move`): for each axis null, or why not: `two_heads` share it, `several_motors` pull its belt together, or `unknown_kinematics`. Null while the printer cannot be asked.',
    },
  ),
  saveSections: Type.Array(Type.String(), {
    description:
      'The config sections a save would write (Klipper’s `save_config_pending_items`), such as `bed_mesh default`; a Z offset waiting is in `unsavedZOffsetMm` instead.',
  }),
  coldPull: Type.Object({ hotC: Type.Integer(), coldC: Type.Integer() }),
  screwsTilt: Type.Union([ScrewsTilt, Type.Null()], {
    description:
      'The bed screws (bed screws 8.3); null on a printer without `[screws_tilt_adjust]` and without a macro bound to `screws_tilt`.',
  }),
  steps: Type.Object({
    moveMm: Type.Object({
      X: Type.Array(Type.Number()),
      Y: Type.Array(Type.Number()),
      Z: Type.Array(Type.Number()),
    }),
    forceMoveMm: Type.Object(
      {
        X: Type.Array(Type.Number()),
        Y: Type.Array(Type.Number()),
        Z: Type.Array(Type.Number()),
      },
      { description: 'The distances of `POST …/force-move`, with their direction.' },
    ),
    babystepMm: Type.Array(Type.Number()),
  }),
});

const MacroEntry = Type.Object({
  name: Type.String(),
  description: Type.Union([Type.String(), Type.Null()]),
});

export interface PrinterControlRouteDeps {
  farm: FarmRuntime;
  runs: Pick<PrintRunRepository, 'open'>;
  printerControl: PrinterControl;
}

/** Who acts, from the request: a kiosk under its own name, a token, or a person in the web app. */
export function actorOf(request: FastifyRequest): ControlActor {
  const principal = request.principal;
  return {
    userId: principal?.userId ?? null,
    name: principal?.kiosk?.screenName ?? principal?.username ?? null,
    via: principal?.kiosk != null ? 'kiosk' : principal?.via === 'token' ? 'api' : 'web',
  };
}

/** The body of a pause or a cancel that waits for Klipper. */
function waiting(action: 'pause' | 'cancel') {
  return {
    code: 'waiting_for_klipper' as const,
    message: `Klipper is still running a command; the ${action} goes when it ends`,
  };
}

/** Sends the answer of a control action that failed; rethrows what is no control error. */
function answerFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  rename: Partial<Record<string, ErrorCode>> = {},
) {
  if (error instanceof ControlRefused) {
    const code = (rename[error.code] ?? error.code) as ErrorCode;
    return reply.code(code === 'printer_not_found' ? 404 : 409).send(fail(code, error.message));
  }
  if (error instanceof ControlFailed) {
    request.log.warn(
      { err: error, printerId: (request.params as { id?: string }).id },
      'A printer refused a control command',
    );
    return reply.code(502).send(fail(rename.command_failed ?? 'command_failed', error.message));
  }
  throw error;
}

/**
 * Printer control and maintenance (printer control spec, sections 1, 6, 7 and 14). The routes are
 * named by what they do to a printer; the web app and a kiosk draw their controls from
 * `GET /api/printers/{id}/control`.
 */
export function printerControlRoutes(app: FastifyInstance, deps: PrinterControlRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printer control'];
  const { printerControl: control } = deps;

  api.get(
    '/api/printers/:id/control',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'What the printer takes now, for every control and maintenance action, and what it offers: the maintenance bindings, the spool temperatures, an unsaved Z offset and the step lists. Whether the caller may act is their permissions’ business; this says what the printer allows.',
        params: IdParams,
        response: { 200: ControlBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const overview = await control.overview(request.params.id);
        return {
          ...overview,
          spoolTempsC: Object.fromEntries(
            Object.entries(overview.spoolTempsC).map(([tool, temp]) => [String(tool), temp]),
          ),
          steps: {
            moveMm: { X: [...MOVE_STEPS_MM.X], Y: [...MOVE_STEPS_MM.Y], Z: [...MOVE_STEPS_MM.Z] },
            forceMoveMm: {
              X: [...FORCE_MOVE_STEPS_MM.X],
              Y: [...FORCE_MOVE_STEPS_MM.Y],
              Z: [...FORCE_MOVE_STEPS_MM.Z],
            },
            babystepMm: [...BABYSTEP_STEPS_MM],
          },
        };
      } catch (error) {
        return answerFailure(request, reply, error);
      }
    },
  );

  api.post(
    '/api/printers/:id/pause',
    {
      config: { permission: 'prints.pause', kiosk: true },
      schema: {
        tags,
        description: `Pauses the running print by the printer’s own pause (its \`PAUSE\` macro). Answers 204 once the printer took it. ${QueuedText} ${RefusalText}`,
        params: IdParams,
        response: Queued,
      },
    },
    async (request, reply) => {
      try {
        const answer = await control.pause(request.params.id, actorOf(request));
        if (answer === 'waiting') return reply.code(202).send(waiting('pause'));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/resume',
    {
      config: { permission: ['prints.pause', 'prints.start'], kiosk: true },
      schema: {
        tags,
        description:
          'Takes on a paused print, as Resume on the printer’s screen does. With `prints.pause` any pause; with `prints.start` alone only a pause at a filament change (M2b spec 6.1), else 409 `not_at_change`. A nozzle a person switched off during the pause is heated back to its target first, and the resume waits for it (printer control spec 4.6). Answers 204 once the printer took it, and the printer log names the person. 409 `not_paused` when the job is not paused, `offline` when Klipper cannot be reached; 502 `resume_failed` when the printer did not take it.',
        params: IdParams,
        response: NoContent,
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (deps.farm.view(id) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const anyPause = request.principal?.permissions.has('prints.pause') === true;
      if (!anyPause && (await deps.runs.open(id))?.atChange !== true) {
        return reply
          .code(409)
          .send(fail('not_at_change', 'The print waits for no filament change'));
      }
      try {
        await control.resume(id, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error, {
          printing: 'not_paused',
          no_print: 'not_paused',
          not_ready: 'offline',
          command_failed: 'resume_failed',
        });
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/cancel-print',
    {
      config: { permission: 'prints.cancel', kiosk: true },
      schema: {
        tags,
        description: `Cancels the running or paused print. The plate is lost: a client asks first (spec 8). The run ends \`cancelled\` and the printer waits for a check, as for any cancel. Answers 204 once the printer took it. ${QueuedText} ${RefusalText}`,
        params: IdParams,
        response: Queued,
      },
    },
    async (request, reply) => {
      try {
        const answer = await control.cancelPrint(request.params.id, actorOf(request));
        if (answer === 'waiting') return reply.code(202).send(waiting('cancel'));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/printers/:id/heaters/:heater',
    {
      config: { permission: 'printers.control', kiosk: true },
      schema: {
        tags,
        description: `Sets one heater’s target, without waiting for it; 0 switches it off. The heater is the id of its reading (\`extruder\`, \`heater_bed\`, \`heater_generic chamber\`); the printer refuses a target above its \`max_temp\` (502). Recorded in the heater commands as a person’s. 409 \`unknown_heater\` for a heater the printer does not list. ${RefusalText}`,
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          heater: Type.String({ maxLength: 100 }),
        }),
        body: Type.Object({ targetC: Type.Number({ minimum: 0, maximum: 500 }) }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.setHeater(
          request.params.id,
          request.params.heater,
          request.body.targetC,
          actorOf(request),
        );
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/printers/:id/fans/:fan',
    {
      config: { permission: 'printers.control', kiosk: true },
      schema: {
        tags,
        description: `Sets a fan’s speed in whole per cent, 0 switching it off, in any job state like a heater target: the part cooling fan (\`fan\`, by \`M106\`) or a \`fan_generic NAME\` (by \`SET_FAN_SPEED\`), as \`GET …/control\` lists them. 409 \`unknown_fan\` for any other fan, such as one Klipper runs by itself. Presses by one person within a minute make one log entry. ${RefusalText}`,
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          fan: Type.String({ maxLength: 100 }),
        }),
        body: Type.Object({ speedPct: Type.Integer({ minimum: 0, maximum: 100 }) }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.setFan(
          request.params.id,
          request.params.fan,
          request.body.speedPct,
          actorOf(request),
        );
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  const Point = Type.Tuple([Type.Number(), Type.Number()]);
  api.get(
    '/api/printers/:id/print-objects',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'The objects of the print as the printer defines them (Klipper’s `exclude_object`), in the file’s order, with the names skipped so far and the one printing now, and the bed’s limits to draw them on. The printer is asked each time; nothing is kept. 409 `not_supported` on a printer without `[exclude_object]`, `offline` or `not_ready` while it cannot be asked; 502 `command_failed` when it does not answer.',
        params: IdParams,
        response: {
          200: Type.Object({
            bed: Type.Union(
              [
                Type.Object({
                  minX: Type.Number(),
                  minY: Type.Number(),
                  maxX: Type.Number(),
                  maxY: Type.Number(),
                }),
                Type.Null(),
              ],
              { description: 'The bed from the X and Y axis limits, in mm; null when unknown.' },
            ),
            objects: Type.Array(
              Type.Object({
                name: Type.String({ description: 'Upper case, as Klipper keeps it.' }),
                center: Type.Union([Point, Type.Null()], {
                  description: 'Its centre as `[x, y]` in mm; null when the file gives none.',
                }),
                polygon: Type.Union([Type.Array(Point), Type.Null()], {
                  description: 'Its outline on the bed in mm; null when the file gives none.',
                }),
              }),
              { description: 'Empty with no print, or for a file that defines no objects.' },
            ),
            excluded: Type.Array(Type.String(), {
              description: 'The objects skipped so far; Klipper keeps them until the next print.',
            }),
            current: Type.Union([Type.String(), Type.Null()], {
              description: 'The object it prints now; null between objects.',
            }),
          }),
          404: ErrorBody,
          409: ErrorBody,
          502: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        return await control.printObjects(request.params.id);
      } catch (error) {
        return answerFailure(request, reply, error);
      }
    },
  );

  api.post(
    '/api/printers/:id/exclude-object',
    {
      config: { permission: 'prints.cancel', kiosk: true },
      schema: {
        tags,
        description: `Skips an object of the running or paused print for the rest of it (Klipper’s \`EXCLUDE_OBJECT\`), by its name in any case, as \`GET …/print-objects\` lists it. Its parts count as rejects once the run settles. An object already skipped answers 204 and sends nothing. 409 \`unknown_object\` for a name the print does not define, \`last_object\` for the last object still printing (cancel the print instead), \`not_supported\` on a printer without \`[exclude_object]\`. The printer log records it with the object’s name; the printer’s mode stays as it is. ${RefusalText}`,
        params: IdParams,
        body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 256 }) }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.excludeObject(request.params.id, request.body.name, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/cool-down',
    {
      config: { permission: 'printers.control', kiosk: true },
      schema: {
        tags,
        description: `Switches every heater off, a paused print’s too (spec 4.3); refused while a print runs. With no job \`POST …/heaters-off\` does the same with \`printers.operate\`. ${RefusalText}`,
        params: IdParams,
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.coolDown(request.params.id, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/home',
    {
      config: { permission: 'printers.control', kiosk: true },
      schema: {
        tags,
        description: `Homes every axis, unless the printer reports them all homed; answers once it is homed. Only with no job. ${RefusalText}`,
        params: IdParams,
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.home(request.params.id, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/move',
    {
      config: { permission: 'printers.control', kiosk: true },
      schema: {
        tags,
        description: `Moves the toolhead along one axis by a step, either way, relative to where it is: 0.1, 1, 10 or 50 mm on X and Y, 0.1, 1 or 10 mm on Z (409 \`not_a_step\` otherwise). Klipper refuses an axis that is not homed or a move out of range (502). Not while a print runs. Moves by one person within a minute make one log entry. ${RefusalText}`,
        params: IdParams,
        body: Type.Object({
          axis: Type.Union([Type.Literal('X'), Type.Literal('Y'), Type.Literal('Z')]),
          distanceMm: Type.Number(),
        }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      const { axis, distanceMm } = request.body;
      if (!MOVE_STEPS_MM[axis].includes(Math.abs(distanceMm))) {
        return reply
          .code(409)
          .send(fail('not_a_step', `${distanceMm} mm is not a step on ${axis}`));
      }
      try {
        await control.move(request.params.id, axis, distanceMm, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/force-move',
    {
      // Not for a kiosk: the person must see the printer and answer for the way it goes.
      config: { permission: 'printers.control' },
      schema: {
        tags,
        description: `Moves an axis that is not homed (Klipper’s \`FORCE_MOVE\`), for a nozzle that sits against the bed or the frame after a power cut. Klipper checks no limit and the axis is still not homed afterwards; a client asks the person first. 0.1, 1 or 10 mm either way, towards the bed (Z below 0) 1 mm at most (409 \`not_a_step\` otherwise). Only with no job. 409 \`axis_homed\` when the axis is homed, \`force_move_off\` when the printer’s config lacks \`enable_force_move\`, \`force_move_unavailable\` when \`forceMove\` of \`GET …/control\` gives a reason for the axis. Moves by one person within a minute make one log entry. ${RefusalText}`,
        params: IdParams,
        body: Type.Object({
          axis: Type.Union([Type.Literal('X'), Type.Literal('Y'), Type.Literal('Z')]),
          distanceMm: Type.Number(),
        }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      const { axis, distanceMm } = request.body;
      try {
        await control.forceMove(request.params.id, axis, distanceMm, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/motors-off',
    {
      config: { permission: ['printers.control', 'printers.operate'], kiosk: true },
      schema: {
        tags,
        description: `Switches the stepper motors off. Only with no job: the head would lose its place. With \`printers.operate\` alone it leaves the printer’s mode as it is, as under a \`left_on\` warning (spec 10.3). ${RefusalText}`,
        params: IdParams,
        response: NoContent,
      },
    },
    async (request, reply) => {
      const controls = request.principal?.permissions.has('printers.control') === true;
      try {
        await control.motorsOff(request.params.id, actorOf(request), controls);
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/babystep',
    {
      config: { permission: 'printers.control', kiosk: true },
      schema: {
        tags,
        description: `Shifts the Z offset by 0.01, 0.025 or 0.05 mm, either way, and moves the nozzle with it; during a print or a pause. The offset lasts until the print ends, and \`POST …/save-config\` keeps it; the print’s total stays within 1 mm (409 \`too_far\`). Babysteps by one person within a minute make one log entry with the offset after them. ${RefusalText}`,
        params: IdParams,
        body: Type.Object({ adjustMm: Type.Number() }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.babystep(request.params.id, request.body.adjustMm, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/maintenance/:action',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description: `Runs a maintenance action by its binding (\`GET …/control\`, \`bindings\`): \`load_filament\` and \`unload_filament\` at \`tempC\` (the last print’s temperature on the tool when left out, else 409 \`temperature_needed\`), heating the nozzle first and waiting when the binding takes no temperature; \`level\` and \`bed_mesh\` home first; \`screws_tilt\` heats the bed to \`bedC\` and waits for it (the last print’s bed temperature when left out, else 409 \`temperature_needed\`; 0 measures the bed as it is), homes every axis even on a homed printer, runs \`SCREWS_TILT_CALCULATE\` or the bound macro without parameters and reads Klipper’s result, which \`GET …/control\` shows in \`screwsTilt\`; the bed stays hot, and 409 \`no_result\` when a bound macro measured nothing; \`cold_pull\` runs its bound macro. \`tool\` picks the tool on a printer with several (the active one by default; 409 \`unknown_tool\`). 409 \`no_binding\` when nothing is bound and the printer has nothing of its own, \`macro_missing\` when the bound macro is not on the printer. Answers 204 once the printer finished. ${RefusalText}`,
        params: Type.Object({
          id: Type.String({ format: 'uuid' }),
          action: Type.Union(MAINTENANCE.map((action) => Type.Literal(action))),
        }),
        body: Type.Optional(
          Type.Object({
            tool: Type.Optional(Type.Integer({ minimum: 0, maximum: 15 })),
            tempC: Type.Optional(Type.Integer({ minimum: 0, maximum: 500 })),
            bedC: Type.Optional(Type.Integer({ minimum: 0, maximum: 200 })),
          }),
        ),
        response: NoContent,
      },
    },
    async (request, reply) => {
      const body = request.body ?? {};
      try {
        await control.maintain(
          request.params.id,
          request.params.action,
          {
            ...(body.tool === undefined ? {} : { tool: body.tool }),
            ...(body.tempC === undefined ? {} : { tempC: body.tempC }),
            ...(body.bedC === undefined ? {} : { bedC: body.bedC }),
          },
          actorOf(request),
        );
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/save-config',
    {
      config: { permission: 'printers.maintain', kiosk: true },
      schema: {
        tags,
        description: `Saves to the printer’s config: first the Z offset babysteps left (\`Z_OFFSET_APPLY_PROBE\` on a printer with a probe, \`Z_OFFSET_APPLY_ENDSTOP\` otherwise), then \`SAVE_CONFIG\`, which restarts Klipper (a client asks first, spec 8). Only with no job; 409 \`nothing_to_save\` when Klipper holds no change and no offset waits. A routine restart over a live connection sets no check. ${RefusalText}`,
        params: IdParams,
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.saveConfig(request.params.id, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/printers/:id/macros',
    {
      config: { permission: 'printers.macros' },
      schema: {
        tags,
        description:
          'The macros of the printer’s allow-list (setting `allowedMacros`), in its order, each with the description Klipper gives it; `present` false for one the printer no longer has, and for every one while the printer cannot be asked.',
        params: IdParams,
        response: {
          200: Type.Array(Type.Object({ ...MacroEntry.properties, present: Type.Boolean() })),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        return await control.macros(request.params.id);
      } catch (error) {
        return answerFailure(request, reply, error);
      }
    },
  );

  api.post(
    '/api/printers/:id/macros/:name',
    {
      config: { permission: 'printers.macros' },
      schema: {
        tags,
        description: `Runs a macro of the allow-list by its bare name, without parameters, and answers once the printer finished it. Only with no job. 409 \`macro_not_allowed\` for a macro not on the list, \`macro_missing\` for one the printer no longer has. ${RefusalText}`,
        params: Type.Object({ id: Type.String({ format: 'uuid' }), name: MACRO_NAME }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      try {
        await control.runMacro(request.params.id, request.params.name, actorOf(request));
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/printers/:id/console',
    {
      config: { permission: 'printers.console' },
      schema: {
        tags,
        description:
          'What the printer’s console says: the commands every program sent it through Moonraker and what Klipper answered, oldest first. Without `since` the last 500 lines; with the `time` of the last line a client has, the lines after it, about once a second. `reset` says that `lines` replace what the client has, because Moonraker no longer holds the line asked from. The printer is asked each time and nothing is kept; while it does not answer, `online` is false and the lines a client has stay true. `running` is the command of the console under way, and `refusal` why the printer takes no line at all now (the codes of `GET …/control`).',
        params: IdParams,
        querystring: Type.Object({
          since: Type.Optional(
            Type.Number({ description: 'The `time` of the last line the client has.' }),
          ),
        }),
        response: {
          200: Type.Object({
            lines: Type.Array(
              Type.Object({
                time: Type.Number({
                  description:
                    'When, by the printer’s own clock, in seconds since 1970; it tells lines apart.',
                }),
                kind: Type.Union([Type.Literal('command'), Type.Literal('response')]),
                text: Type.String({
                  description:
                    'As the printer has it: Klipper starts an error with `!!` and a remark with `//`.',
                }),
              }),
            ),
            reset: Type.Boolean(),
            online: Type.Boolean(),
            running: Type.Union([
              Type.Object({
                line: Type.String(),
                by: Type.Union([Type.String(), Type.Null()]),
                since: Type.String({ format: 'date-time' }),
              }),
              Type.Null(),
            ]),
            refusal: Type.Union([Type.String(), Type.Null()]),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        const { running, ...rest } = await control.console(
          request.params.id,
          request.query.since ?? null,
        );
        return {
          ...rest,
          running: running === null ? null : { ...running, since: running.since.toISOString() },
        };
      } catch (error) {
        return answerFailure(request, reply, error);
      }
    },
  );

  api.post(
    '/api/printers/:id/console',
    {
      config: { permission: 'printers.console' },
      schema: {
        tags,
        description: `Sends one line of G-code as it is (ADR 0024). Answers 204 once Klipper ran it, or 202 \`still_running\` after five seconds: the command goes on, \`running\` of \`GET …/console\` shows it, and other actions answer 409 \`action_in_progress\` until it ends, the emergency stop and a restart aside. An unknown command answers 204 as Klipper does and says so on the console. \`M112\` goes as the emergency stop at any time. 409 \`not_a_command\` for no command, several lines or a control character; \`print_from_farm\` for a command that starts a print (\`SDCARD_PRINT_FILE\`, \`M23\`, \`M24\`); \`not_during_print\` while a print runs or is paused, for every command but those known neither to move nor to heat (\`duringPrint\` of \`GET …/console/commands\`). The printer log records the line with the person. A question such as \`M105\` leaves an auto printer in auto. ${RefusalText}`,
        params: IdParams,
        body: Type.Object({ line: Type.String({ minLength: 1, maxLength: CONSOLE_LINE_MAX }) }),
        response: {
          ...NoContent,
          202: Type.Object({ code: Type.Literal('still_running'), message: Type.String() }),
        },
      },
    },
    async (request, reply) => {
      try {
        const answer = await control.sendConsole(
          request.params.id,
          request.body.line,
          actorOf(request),
        );
        if (answer === 'running') {
          return reply.code(202).send({
            code: 'still_running' as const,
            message: 'Klipper is still running the command; the console shows when it ends',
          });
        }
      } catch (error) {
        return answerFailure(request, reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/printers/:id/console/commands',
    {
      config: { permission: 'printers.console' },
      schema: {
        tags,
        description:
          'The commands the printer describes, macros included, by name, each with Klipper’s own description. `G1`, `M104` and the like have none, so they are not listed. `duringPrint` says whether the console sends the command while a print runs.',
        params: IdParams,
        response: {
          200: Type.Array(
            Type.Object({
              name: Type.String(),
              help: Type.String(),
              duringPrint: Type.Boolean(),
            }),
          ),
          404: ErrorBody,
          409: ErrorBody,
          502: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        return await control.consoleCommands(request.params.id);
      } catch (error) {
        return answerFailure(request, reply, error);
      }
    },
  );

  api.get(
    '/api/printers/:id/macro-candidates',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Every macro the printer lists that may go on its allow-list, with its description: names starting with `_` and the macros with their own buttons (`PRINT_START`, `PRINT_END`, `START_PRINT`, `END_PRINT`, `PAUSE`, `RESUME`, `CANCEL_PRINT`, `SAVE_CONFIG`) are left out. Empty while the printer cannot be asked.',
        params: IdParams,
        response: { 200: Type.Array(MacroEntry), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return await control.macroCandidates(request.params.id);
      } catch (error) {
        if (error instanceof ControlRefused) return answerFailure(request, reply, error);
        return [];
      }
    },
  );
}
