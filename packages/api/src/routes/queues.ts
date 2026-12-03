import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  callSafely,
  type FarmHooks,
  type Queue,
  type QueueOwner,
  QueueRuleError,
} from '@plastic-barrel/core';
import type { QueueRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { Permission } from '../permissions.ts';
import type { QueueOutlook } from '../queue-outlook.ts';
import { DecisionSchema, decisionOut } from '../scheduler-decisions.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';
import type { TimeBars } from '../time-bars.ts';

const Id = Type.String({ format: 'uuid' });

const Ends = Type.Union([Type.Literal('any'), Type.Literal('here'), Type.Literal('away')], {
  description:
    'When a plate of the queue may end (scheduler rethink spec 6.3): `any`, `here` (while someone is at the location) or `away` (after today’s presence ends).',
});

const Owner = Type.Object({
  kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
  id: Id,
});

export const ColourRuleSchema = Type.Object({
  roleId: Id,
  materials: Type.Union([
    Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 20 }),
    Type.Null(),
  ]),
  mode: Type.Union([
    Type.Literal('any'),
    Type.Literal('named'),
    Type.Literal('hex'),
    Type.Literal('filament'),
  ]),
  values: Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { maxItems: 100 }),
});

const Count = Type.Integer({ minimum: 1, maximum: 1_000_000 });

const Progress = Type.Object({
  target: Type.Union([Type.Integer(), Type.Null()], {
    description:
      'The target of a row outside orders; the cap of a row from an order, null for none.',
  }),
  made: Type.Integer({ description: 'Made by this row: on a row from an order, its share.' }),
  printing: Type.Integer({ description: 'Printing for this row now.' }),
  left: Type.Integer({
    description:
      'What the row still needs: on a row from an order the smaller of the order’s left and what the cap leaves (shared order counter spec 5.4).',
  }),
  order: Type.Optional(
    Type.Object(
      {
        needed: Type.Integer({ description: 'Required plus margin.' }),
        made: Type.Integer(),
        printing: Type.Integer(),
        left: Type.Integer({ description: 'Needed less made and printing, never below 0.' }),
      },
      { description: 'The order’s counter of the part, the same on every row from the order.' },
    ),
  ),
});

export const QueueRowSchema = Type.Object({
  id: Id,
  queueId: Id,
  orderId: Type.Union([Id, Type.Null()], {
    description: 'The order the row prints for; null for a row by hand.',
  }),
  productId: Type.Optional(
    Type.Union([Id, Type.Null()], {
      description:
        'The product its order asks kits of, which a product’s pause reaches (rethink spec 11.7a); null for a row by hand or of an order for one part.',
    }),
  ),
  group: Type.Integer({
    description: 'Rows with the same number have equal priority; 1 to n with no gaps, 1 first.',
  }),
  position: Type.Integer({ description: 'The order of the rows within the group, 0 first.' }),
  plateIds: Type.Array(Id, { description: 'The plates of the row, the preferred first.' }),
  targets: Type.Record(Type.String(), Type.Union([Type.Integer(), Type.Null()]), {
    description:
      'By part id: the target of a row outside orders; the cap of a row from an order, null for none.',
  }),
  rules: Type.Record(Type.String(), Type.Array(ColourRuleSchema), {
    description: 'Colour rules by part id.',
  }),
  progress: Type.Record(Type.String(), Progress, {
    description: 'Made, printing and left of each part, read from the row’s runs.',
  }),
  done: Type.Boolean({ description: 'The target is made and nothing of the row prints.' }),
});

const Colour = Type.String({
  pattern: '^(series-[1-8]|#[0-9a-f]{6})$',
  description:
    'The colour on the time bars: a palette name, series-1 to series-8, or any colour as #rrggbb in lower case.',
});

const ShiftPeople = (description: string) =>
  Type.Array(Type.String({ format: 'uuid' }), { maxItems: 100, description });

/** The queue condition "who is on shift" (queue who is on shift spec). */
const ShiftSchema = Type.Object(
  {
    only: ShiftPeople('Only these people are at the location, and nobody else.'),
    notOnly: ShiftPeople('Someone who is not one of these people is there too.'),
    someOf: ShiftPeople('At least one of these people is there; others do not matter.'),
    noneOf: ShiftPeople('None of these people is there.'),
  },
  {
    description:
      'Who may be at the location when a plate can be taken off: user ids per line, an empty line off. A plate passes when every line with people holds. A removed account stays in a line and is never there.',
  },
);

export const QueueSchema = Type.Object({
  id: Id,
  owner: Owner,
  preset: Type.Union([
    Type.Literal('manual'),
    Type.Literal('day'),
    Type.Literal('night'),
    Type.Literal('rest'),
    Type.Null(),
  ]),
  name: Type.Union([Type.String(), Type.Null()], {
    description: 'The name a person gave; null shows the preset’s name in the reader’s language.',
  }),
  position: Type.Integer({ description: '0 for Manual, then 1 to n.' }),
  ends: Ends,
  spoolLasts: Type.Boolean(),
  colour: Colour,
  schedulerId: Type.String({
    description:
      'The scheduler that picks its plates: `player`, or the id of a registered outside scheduler (rethink spec 11.6b).',
  }),
  days: Type.Optional(
    Type.Union([Type.Array(Type.Integer({ minimum: 1, maximum: 7 })), Type.Null()], {
      description:
        'The days of the week its prints may run on, 1 Monday to 7 Sunday, in the location’s zone; every day a print runs on must be one of them (rethink spec 6.6). Null or left out: any day.',
    }),
  ),
  from: Type.Optional(
    Type.Union([DateTime, Type.Null()], {
      description: 'Its prints start at this moment or later; null or left out: no limit.',
    }),
  ),
  to: Type.Optional(
    Type.Union([DateTime, Type.Null()], {
      description: 'Its prints end at this moment or earlier; null or left out: no limit.',
    }),
  ),
  shift: Type.Optional(ShiftSchema),
  rows: Type.Array(QueueRowSchema, { description: 'Active rows by group, then done rows.' }),
  end: Type.Optional(
    Type.Union(
      [
        Type.Object({
          at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
            description:
              'When the last plate is about done; null beyond the presence that is known.',
          }),
          printS: Type.Number({ description: 'Printing its rows still need, on one printer.' }),
          plates: Type.Integer(),
          nights: Type.Optional(Type.Integer()),
        }),
        Type.Null(),
      ],
      {
        description:
          'The rough end of the queue (scheduler rethink spec 14.1a); null when it has nothing to print. Lists carry it; a single queue changed leaves it out.',
      },
    ),
  ),
});

export const GroupChoiceSchema = Type.Union(
  [
    Type.Object({ join: Type.Integer({ minimum: 1 }) }),
    Type.Object({ newAt: Type.Integer({ minimum: 1 }) }),
  ],
  {
    description:
      'An existing group to join, or a new group at a place: `newAt` 1 for first, n + 1 for last.',
  },
);

const RowBody = Type.Object({
  orderId: Type.Optional(Type.Union([Id, Type.Null()])),
  plateIds: Type.Array(Id, { minItems: 1, maxItems: 20 }),
  targets: Type.Record(Type.String({ format: 'uuid' }), Type.Union([Count, Type.Null()]), {
    maxProperties: 50,
  }),
  rules: Type.Record(
    Type.String({ format: 'uuid' }),
    Type.Array(ColourRuleSchema, { maxItems: 50 }),
    {
      maxProperties: 50,
    },
  ),
});

/** Tells the `queueChanged` listeners about each queue, once. */
export async function announceQueues(
  hooks: FarmHooks,
  queueIds: Iterable<string>,
  onError: (error: unknown, tap: string) => void,
): Promise<void> {
  for (const queueId of new Set(queueIds)) {
    await callSafely(hooks.queueChanged, { queueId }, onError);
  }
}

const Instant = Type.String({ format: 'date-time' });
const MaybeInstant = Type.Union([Instant, Type.Null()]);

const TimeBarsSchema = Type.Object({
  now: Instant,
  from: Type.String({ format: 'date-time', description: 'The start of today at the location.' }),
  until: Type.String({ format: 'date-time', description: 'The end of the forecast.' }),
  zone: Type.String({ description: 'The location’s time zone.' }),
  off: Type.Boolean({
    description:
      'True while auto starts are off: no scheduler runs, so the bars hold no forecast (rethink spec 11.6c).',
  }),
  printers: Type.Array(
    Type.Object({
      id: Id,
      name: Type.String(),
      mode: Type.Union([
        Type.Literal('auto'),
        Type.Literal('manual'),
        Type.Literal('out_of_service'),
      ]),
    }),
    { description: 'The location’s printers by name.' },
  ),
  starts: Type.Array(
    Type.Object({
      printerId: Id,
      queueId: Id,
      rowId: Id,
      plateId: Id,
      plateName: Type.String(),
      printAt: Instant,
      endsAt: Instant,
      readyAt: Type.String({ format: 'date-time', description: 'The end plus cooling.' }),
      clearedAt: Type.Union([Instant, Type.Null()], {
        description:
          'When a visit clears it and the printer is free again; null when none is known.',
      }),
      listOrder: Type.Boolean({
        description:
          'True when the queue’s outside scheduler gave no answer for this moment, so the forecast took the first fitting plate in list order (rethink spec 11.6i).',
      }),
    }),
    { description: 'The plates the forecast starts, in the order it starts them.' },
  ),
  visits: Type.Array(Type.Object({ at: Instant, printerIds: Type.Array(Id) }), {
    description:
      'The visits the forecast plays, in time order: those that clear the plates on the printers now and those of its own starts, grouped within the visit tolerance as the farm plans them.',
  }),
  measurements: Type.Array(
    Type.Object({
      printerId: Id,
      from: Type.String({
        format: 'date-time',
        description: 'When the bed starts to heat for the measurement.',
      }),
      to: Instant,
      forced: Type.Boolean({
        description: 'True for a forced measurement, which may keep the printer idle longer.',
      }),
    }),
    {
      description:
        'The controlled bed measurements the forecast expects the queue player to run, in time order: in front of a plate or on a printer with nothing to print (rethink spec 10.6).',
    },
  ),
  runs: Type.Array(
    Type.Object({
      printerId: Id,
      runId: Id,
      plateName: Type.String(),
      rowId: Type.Union([Id, Type.Null()]),
      startedAt: Instant,
      pauses: Type.Array(
        Type.Object({
          from: Instant,
          to: Type.Union([Instant, Type.Null()]),
          cause: Type.Union(
            [
              Type.Literal('runout'),
              Type.Literal('jam'),
              Type.Literal('filament_change'),
              Type.Null(),
            ],
            {
              description:
                'Why it paused, when the printer said: runout (no filament), jam (the filament stopped moving) or filament_change (a planned change of filament).',
            },
          ),
        }),
        {
          description:
            'The run’s pauses in time order, from the printer’s log and the pause going on; the one going on has no end.',
        },
      ),
      endsAt: Type.Union([Instant, Type.Null()], {
        description: 'When it ended, or for a print going on when the printer expects it to end.',
      }),
      ended: Type.Boolean(),
      settledAt: MaybeInstant,
      clearedAt: Type.Union([Instant, Type.Null()], {
        description:
          'For the printer’s last run while it prints or waits for a person: when the visit forecast expects it cleared, as the forecast plays it; null otherwise.',
      }),
    }),
    { description: 'Runs that ended since the start of today or have not ended.' },
  ),
  presence: Type.Array(Type.Object({ from: Instant, to: Instant }), {
    description: 'When someone is at the location, as the forecast plays it.',
  }),
  blocks: Type.Array(Type.Object({ printerId: Id, from: Instant, to: MaybeInstant }), {
    description: 'Print blocks on the location’s printers; `to` null until a person lifts it.',
  }),
  queues: Type.Array(QueueSchema, {
    description: 'The location’s queues and its printers’ own, without their ends.',
  }),
});

const RULE_STATUS: Record<QueueRuleError['code'], number> = {
  not_found: 404,
  manual_fixed: 409,
  order_mismatch: 400,
  no_variant: 400,
  mixed_parts: 400,
  no_target: 400,
  no_name: 400,
  bad_colour: 400,
  plate_archived: 400,
  too_many: 409,
  bad_window: 400,
};

export function sendRuleError(reply: FastifyReply, error: QueueRuleError): FastifyReply {
  const code = error.code === 'not_found' ? 'queue_not_found' : error.code;
  return reply.code(RULE_STATUS[error.code]).send(fail(code, error.message));
}

/**
 * Who may change what (scheduler rethink spec 11.4a): a location's queues need `queues.manage`, its
 * rows `queues.rows`; a printer's queues and rows also take `prints.start`, since the person who
 * starts prints on a printer lays out its own queues.
 */
export function may(
  request: FastifyRequest,
  owner: QueueOwner,
  what: 'structure' | 'rows',
): boolean {
  const has = (permission: Permission) => request.principal?.permissions.has(permission) ?? false;
  const own = what === 'structure' ? has('queues.manage') : has('queues.rows');
  return own || (owner.kind === 'printer' && has('prints.start'));
}

const STRUCTURE: readonly Permission[] = ['queues.manage', 'prints.start'];
const ROWS: readonly Permission[] = ['queues.rows', 'prints.start'];

/**
 * Queues on locations and printers and their rows (scheduler rethink spec 4, 5, 6, 11.4a).
 * `queues.view` reads them.
 */
export function queueRoutes(
  app: FastifyInstance,
  deps: {
    queues: QueueRepository;
    outlook: Pick<QueueOutlook, 'ends' | 'nextRow' | 'knows'>;
    /** The time bars of a location (spec 14.2); null for a location the farm does not know. */
    timeBars: (locationId: string, options: { toleranceS?: number }) => Promise<TimeBars | null>;
    hooks: FarmHooks;
    onHookError: (error: unknown, tap: string) => void;
    /** Whether a scheduler id names the player or a registered outside scheduler. */
    schedulerKnown?: (schedulerId: string) => Promise<boolean>;
    /** Whether auto starts are on; while off, nothing suggests (spec 11.6c). On when left out. */
    autoStarts?: () => Promise<boolean>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['queues'];
  const announce = (ids: Iterable<string>) => announceQueues(deps.hooks, ids, deps.onHookError);
  const forbidden = (reply: FastifyReply) =>
    reply.code(403).send(fail('missing_permission', 'Missing permission for this queue'));

  /** Runs `work`, answering a refused rule with its code. */
  async function guarded<T>(
    reply: FastifyReply,
    work: () => Promise<T>,
  ): Promise<T | FastifyReply> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof QueueRuleError) return sendRuleError(reply, error);
      throw error;
    }
  }

  /** Queues with their rough ends, as the lists answer them. */
  const withEnds = async (queues: Queue[], locationId: string) => {
    const ends = await deps.outlook.ends(queues, locationId);
    return queues.map((queue) => {
      const end = ends.get(queue.id);
      return {
        ...queue,
        end:
          end === undefined || end.plates === 0
            ? null
            : { ...end, at: end.at?.toISOString() ?? null },
      };
    });
  };

  const queueOf = async (id: string): Promise<Queue | null> => {
    try {
      return await deps.queues.get(id);
    } catch (error) {
      if (error instanceof QueueRuleError) return null;
      throw error;
    }
  };

  api.get(
    '/api/locations/:id/queues',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description: 'The queues of a location in their order, Manual first, with their rows.',
        params: IdParams,
        response: { 200: Type.Array(QueueSchema) },
      },
    },
    async (request) =>
      withEnds(
        await deps.queues.list({ kind: 'location', id: request.params.id }),
        request.params.id,
      ),
  );

  api.get(
    '/api/locations/:id/time-bars',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description:
          'The time bars of a location (scheduler rethink spec 14.2): its printers, the player played forward from now to a month after the start of today with the visits that clear its plates, the runs since the start of today, the presence windows, the print blocks and the queues the printers there walk. The forecast plays printers in manual too, since people there take the next row; out-of-service printers get nothing. 404 `location_not_found`.',
        params: IdParams,
        querystring: Type.Object({
          toleranceMin: Type.Optional(
            Type.Integer({
              minimum: 0,
              maximum: 240,
              description:
                'Plays the visits with this tolerance in minutes instead of the one in force, to preview a change; nothing is stored.',
            }),
          ),
        }),
        response: { 200: TimeBarsSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { toleranceMin } = request.query;
      const bars = await deps.timeBars(
        request.params.id,
        toleranceMin === undefined ? {} : { toleranceS: toleranceMin * 60 },
      );
      if (bars === null) {
        return reply.code(404).send(fail('location_not_found', 'No such location'));
      }
      const at = (date: Date) => date.toISOString();
      const maybe = (date: Date | null) => (date === null ? null : date.toISOString());
      return {
        now: at(bars.now),
        from: at(bars.from),
        until: at(bars.until),
        zone: bars.zone,
        off: bars.off,
        printers: bars.printers,
        starts: bars.starts.map((start) => ({
          printerId: start.printerId,
          queueId: start.queueId,
          rowId: start.rowId,
          plateId: start.plateId,
          plateName: start.plateName,
          printAt: at(start.printAt),
          endsAt: at(start.endsAt),
          readyAt: at(start.readyAt),
          clearedAt: maybe(start.clearedAt),
          listOrder: start.listOrder,
        })),
        visits: bars.visits.map((visit) => ({ at: at(visit.at), printerIds: visit.printerIds })),
        measurements: bars.measurements.map((one) => ({
          printerId: one.printerId,
          from: at(one.from),
          to: at(one.to),
          forced: one.forced,
        })),
        runs: bars.runs.map((run) => ({
          ...run,
          startedAt: at(run.startedAt),
          pauses: run.pauses.map((pause) => ({
            ...pause,
            from: at(pause.from),
            to: maybe(pause.to),
          })),
          endsAt: maybe(run.endsAt),
          settledAt: maybe(run.settledAt),
          clearedAt: maybe(run.clearedAt),
        })),
        presence: bars.presence.map((window) => ({ from: at(window.from), to: at(window.to) })),
        blocks: bars.blocks.map((block) => ({
          ...block,
          from: at(block.from),
          to: maybe(block.to),
        })),
        queues: bars.queues,
      };
    },
  );

  api.get(
    '/api/printers/:id/queues',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags,
        description:
          'A printer’s own queues and its location’s, in the order it walks them, and its tick "only its own queues" (spec 4.5). 404 `printer_not_found`.',
        params: IdParams,
        response: {
          200: Type.Object({
            locationId: Id,
            ownOnly: Type.Boolean(),
            own: Type.Array(QueueSchema),
            location: Type.Array(QueueSchema),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        const walk = await deps.queues.forPrinter(request.params.id);
        return {
          ...walk,
          own: await withEnds(walk.own, walk.locationId),
          location: await withEnds(walk.location, walk.locationId),
        };
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return reply.code(404).send(fail('printer_not_found', 'No such printer'));
        }
        throw error;
      }
    },
  );

  api.get(
    '/api/printers/:id/next-row',
    {
      config: { permission: ['queues.view', 'prints.start'] },
      schema: {
        tags,
        description:
          'What the schedulers would start on the printer now (scheduler rethink spec 10.2, 11.6i): the farm walks its queues as if it were ready, and the scheduler of the queue it reaches picks, an outside one asked about it as imagined. Its `start` names the queue, row, plate and version, when it ends and why; `nothing` says why nothing fits. `outcome` is `suggested`. While auto starts are off nothing suggests: `decision` is null and `off` true, unless `asIfOn` asks what would start once they are on, as the dialog that turns them on does (11.6c). 404 `printer_not_found`.',
        params: IdParams,
        querystring: Type.Object({ asIfOn: Type.Optional(Type.Boolean()) }),
        response: {
          200: Type.Object({
            decision: Type.Union([DecisionSchema, Type.Null()], {
              description: 'Null when the printer walks no queue of a location the farm knows.',
            }),
            presenceEnd: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
              description: 'When today’s presence at the printer’s location ends; null for none.',
            }),
            off: Type.Boolean({ description: 'True while auto starts are off: nothing suggests.' }),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const off = !((await deps.autoStarts?.()) ?? true);
      if (off && request.query.asIfOn !== true) {
        if (!(await deps.outlook.knows(request.params.id))) {
          return reply.code(404).send(fail('printer_not_found', 'No such printer'));
        }
        return { decision: null, presenceEnd: null, off: true };
      }
      const answer = await deps.outlook.nextRow(request.params.id);
      if (answer === null)
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      return {
        decision: answer.decision === null ? null : decisionOut(answer.decision, answer.input),
        presenceEnd: answer.presenceEnd?.toISOString() ?? null,
        off,
      };
    },
  );

  api.put(
    '/api/printers/:id/own-queues-only',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Sets the tick "only its own queues": the printer takes nothing from its location’s queues.',
        params: IdParams,
        body: Type.Object({ on: Type.Boolean() }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!may(request, { kind: 'printer', id: request.params.id }, 'structure')) {
        return forbidden(reply);
      }
      const done = await guarded(reply, () =>
        deps.queues.setOwnOnly(request.params.id, request.body.on),
      );
      if (done !== undefined) return done;
      const own = await deps.queues.list({ kind: 'printer', id: request.params.id });
      await announce(own.map((queue) => queue.id));
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/queues',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description: 'Adds a queue to a location or a printer, after its others.',
        body: Type.Object({
          owner: Owner,
          name: Type.String({ minLength: 1, maxLength: 80 }),
          ends: Type.Optional(Ends),
          spoolLasts: Type.Optional(Type.Boolean()),
          colour: Type.Optional(Colour),
        }),
        response: { 201: QueueSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { owner, ...input } = request.body;
      if (!may(request, owner, 'structure')) return forbidden(reply);
      const created = await guarded(reply, () => deps.queues.create(owner, input));
      if (!('id' in created)) return created;
      await announce([created.id]);
      return reply.code(201).send(created);
    },
  );

  api.patch(
    '/api/queues/:id',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Renames a queue, changes its conditions, its days of the week and window (rethink spec 6.6), who is on shift (a line left out keeps its people) or its colour. 400 `bad_window` for a window that ends before it starts; 409 `manual_fixed` for the Manual queue.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
          ends: Type.Optional(Ends),
          spoolLasts: Type.Optional(Type.Boolean()),
          colour: Type.Optional(Colour),
          days: Type.Optional(
            Type.Union([
              Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { maxItems: 7 }),
              Type.Null(),
            ]),
          ),
          from: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
          to: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
          shift: Type.Optional(Type.Partial(ShiftSchema)),
        }),
        response: {
          200: QueueSchema,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'structure')) return forbidden(reply);
      const { from, to, ...rest } = request.body;
      const changed = await guarded(reply, () =>
        deps.queues.update(queue.id, {
          ...rest,
          ...(from === undefined ? {} : { from: from === null ? null : new Date(from) }),
          ...(to === undefined ? {} : { to: to === null ? null : new Date(to) }),
        }),
      );
      if (!('id' in changed)) return changed;
      await announce([queue.id]);
      return changed;
    },
  );

  api.put(
    '/api/queues/:id/scheduler',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Names the scheduler that picks the queue’s plates (rethink spec 11.6b): `player` or a ' +
          'registered outside scheduler, Manual included. 400 `unknown_scheduler` for any other id.',
        params: IdParams,
        body: Type.Object({ schedulerId: Type.String({ minLength: 1, maxLength: 63 }) }),
        response: { 200: QueueSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'structure')) return forbidden(reply);
      const { schedulerId } = request.body;
      const known =
        schedulerId === 'player' || ((await deps.schedulerKnown?.(schedulerId)) ?? false);
      if (!known) {
        return reply.code(400).send(fail('unknown_scheduler', 'No such scheduler'));
      }
      const changed = await deps.queues.setScheduler(queue.id, schedulerId);
      await announce([queue.id]);
      return changed;
    },
  );

  api.delete(
    '/api/queues/:id',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description: 'Deletes a queue and its rows. 409 `manual_fixed` for the Manual queue.',
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'structure')) return forbidden(reply);
      const done = await guarded(reply, () => deps.queues.remove(queue.id));
      if (done !== undefined) return done;
      await announce([queue.id]);
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/queues/order',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags,
        description:
          'Orders the queues of a location or a printer: `ids` names each of them but Manual once; Manual stays first.',
        body: Type.Object({ owner: Owner, ids: Type.Array(Id, { maxItems: 100 }) }),
        response: { 200: Type.Array(QueueSchema), 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!may(request, request.body.owner, 'structure')) return forbidden(reply);
      const queues = await guarded(reply, () =>
        deps.queues.reorder(request.body.owner, request.body.ids),
      );
      if (!Array.isArray(queues)) return queues;
      await announce(queues.map((queue) => queue.id));
      return queues;
    },
  );

  api.post(
    '/api/queues/:id/rows',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description:
          'Adds a row to a queue in a group (spec 5). 400 `no_variant`, `no_target` or `mixed_parts` when the plates and targets do not make one row.',
        params: IdParams,
        body: Type.Object({ ...RowBody.properties, group: GroupChoiceSchema }),
        response: { 201: QueueRowSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await queueOf(request.params.id);
      if (queue === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'rows')) return forbidden(reply);
      const { group, ...input } = request.body;
      const row = await guarded(reply, () => deps.queues.addRow(queue.id, input, group));
      if (!('id' in row)) return row;
      await announce([queue.id]);
      return reply.code(201).send(row);
    },
  );

  /** The queue a row stands in, or a 404 sent. */
  async function rowQueue(reply: FastifyReply, rowId: string): Promise<Queue | null> {
    try {
      const row = await deps.queues.row(rowId);
      return await deps.queues.get(row.queueId);
    } catch (error) {
      if (error instanceof QueueRuleError) {
        reply.code(404).send(fail('row_not_found', 'No such row'));
        return null;
      }
      throw error;
    }
  }

  api.patch(
    '/api/queue-rows/:id',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description:
          'Changes a row’s plates, targets or colour rules, or its order: `orderId` gives a row ' +
          'outside orders to an order, null takes it out with a count of its own. The row then ' +
          'counts only the runs of its new kind.',
        params: IdParams,
        body: Type.Partial(RowBody),
        response: { 200: QueueRowSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      if (!may(request, queue.owner, 'rows')) return forbidden(reply);
      const row = await guarded(reply, () =>
        deps.queues.updateRow(request.params.id, request.body),
      );
      if (!('id' in row)) return row;
      await announce([queue.id]);
      return row;
    },
  );

  api.post(
    '/api/queue-rows/:id/split',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description:
          'Splits a row (rethink spec 11.7d): `parts` by part id leave what the row still has to make ' +
          'for a new row of the same order, plates and colour rules, last in `queueId` as a group of ' +
          'its own; the same queue when left out. The row keeps what it made and what prints. 409 ' +
          '`too_many` for more than the row has left or all of its target; 400 `no_target` for nothing.',
        params: IdParams,
        body: Type.Object({
          queueId: Type.Optional(Id),
          parts: Type.Record(Type.String(), Type.Integer({ minimum: 0 }), { maxProperties: 50 }),
        }),
        response: {
          200: Type.Object({ row: QueueRowSchema, split: QueueRowSchema }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      const target =
        request.body.queueId === undefined ? queue : await queueOf(request.body.queueId);
      if (target === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'rows') || !may(request, target.owner, 'rows')) {
        return forbidden(reply);
      }
      const split = await guarded(reply, () =>
        deps.queues.splitRow(request.params.id, request.body.parts, target.id),
      );
      if (!('row' in split)) return split;
      await announce([queue.id, target.id]);
      return split;
    },
  );

  api.put(
    '/api/queue-rows/:id/place',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description:
          'Moves a row into a group, to a place in it, or into another queue the person may lay out.',
        params: IdParams,
        body: Type.Object({
          queueId: Type.Optional(Id),
          group: GroupChoiceSchema,
          index: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
        response: { 200: QueueRowSchema, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      const target =
        request.body.queueId === undefined ? queue : await queueOf(request.body.queueId);
      if (target === null) return reply.code(404).send(fail('queue_not_found', 'No such queue'));
      if (!may(request, queue.owner, 'rows') || !may(request, target.owner, 'rows')) {
        return forbidden(reply);
      }
      const row = await guarded(reply, () => deps.queues.placeRow(request.params.id, request.body));
      if (!('id' in row)) return row;
      await announce([queue.id, target.id]);
      return row;
    },
  );

  api.delete(
    '/api/queue-rows/:id',
    {
      config: { permission: ROWS },
      schema: {
        tags,
        description: 'Removes a row. Its runs keep the order they printed for.',
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await rowQueue(reply, request.params.id);
      if (queue === null) return reply;
      if (!may(request, queue.owner, 'rows')) return forbidden(reply);
      await deps.queues.removeRow(request.params.id);
      await announce([queue.id]);
      return reply.code(204).send(null);
    },
  );
}
