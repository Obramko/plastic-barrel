import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime } from '@plastic-barrel/core';
import { type ShadowStart, shadowComparison } from '@plastic-barrel/core';
import type {
  PlateRepository,
  PrinterRepository,
  PrintRunRepository,
  SchedulerDecisionLogRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';

const NullableDateTime = Type.Union([DateTime, Type.Null()]);

const LoggedDecisionSchema = Type.Object({
  printerId: Type.String({ format: 'uuid' }),
  decidedAt: DateTime,
  mode: Type.Union([Type.Literal('off'), Type.Literal('shadow'), Type.Literal('on')], {
    description:
      'The scheduler mode the decision was made in. `off` marks the moment the scheduler stopped deciding.',
  }),
  kind: Type.Union(
    [Type.Literal('start'), Type.Literal('wait'), Type.Literal('measure'), Type.Literal('none')],
    {
      description:
        '`start`: the printer would get a plate. `wait`: it would wait. `measure`: it would measure its bed. `none`: the engine left the printer out, for example because it prints or its plate waits to be cleared.',
    },
  ),
  reason: Type.String({
    description:
      'For `start` the rule that chose the plate (such as `priority` or `idle_swap`), for `wait` the wait reason (such as `no_demand`), for `measure` its reason, and for `none` why the printer was left out (such as `busy`, `not_cleared` or `off`).',
  }),
  plateId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  versionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  orderId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: 'The lead order of a start.',
  }),
  heatAt: Type.Union([DateTime, Type.Null()], {
    description: 'When pre-heat would begin, or when a measurement would.',
  }),
  printAt: NullableDateTime,
  endsAt: NullableDateTime,
  awaitsConfirmation: Type.Boolean(),
  explanation: Type.Array(Type.String(), {
    description: 'The engine’s explanation, one line each, in English.',
  }),
});

const PlateId = Type.Union([Type.String({ format: 'uuid' }), Type.Null()]);
const PlateName = Type.Union([Type.String(), Type.Null()], {
  description: 'The plate’s name; null when the plate left the catalog since.',
});
const Person = Type.Object({ userId: Type.String({ format: 'uuid' }), username: Type.String() });

const ShadowRowSchema = Type.Object({
  decidedAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description: 'When the scheduler made the decision.',
  }),
  scheduler: Type.Object(
    {
      kind: Type.Union([Type.Literal('start'), Type.Literal('wait')]),
      reason: Type.String({
        description:
          'For `start` the rule that chose the plate (such as `priority`), for `wait` the wait ' +
          'reason (such as `no_demand`), as in `GET /api/scheduler/decision-log`.',
      }),
      plateId: PlateId,
      plateName: PlateName,
      heatAt: Type.Union([DateTime, Type.Null()], {
        description: 'When the scheduler would have begun the pre-heat; null for a wait.',
      }),
    },
    { description: 'What the scheduler would have done.' },
  ),
  started: Type.Union(
    [
      Type.Object({
        runId: Type.String({ format: 'uuid' }),
        at: Type.Unsafe<Date>({
          type: 'string',
          format: 'date-time',
          description: 'When the print run opened: the moment the start was asked for.',
        }),
        plateId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
          description: 'Null for a file the catalog does not know.',
        }),
        plateName: PlateName,
        source: Type.Union(
          [Type.Literal('manager'), Type.Literal('printer'), Type.Literal('external')],
          {
            description:
              '`manager` for a start from the manager, `printer` from the printer’s screen, ' +
              '`external` for a print the farm adopted.',
          },
        ),
        startedBy: Type.Union([Person, Type.Null()], {
          description: 'The account that started it; null when the farm does not know.',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The start that followed the decision; null for `nothing_started`.' },
  ),
  match: Type.Union(
    [
      Type.Literal('same'),
      Type.Literal('other'),
      Type.Literal('would_wait'),
      Type.Literal('nothing_started'),
    ],
    {
      description:
        '`same`: people started the plate the scheduler chose. `other`: they started another ' +
        'plate or a file the catalog does not know. `would_wait`: the scheduler would have let ' +
        'the printer wait, and people started something. `nothing_started`: the scheduler would ' +
        'have started a plate, and nobody started anything before its next entry for the printer.',
    },
  ),
  picks: Type.Array(
    Type.Object({
      pickedAt: DateTime,
      kind: Type.Union([Type.Literal('switch'), Type.Literal('confirm')], {
        description: '`switch` to a plate, or `confirm` of the scheduler’s start.',
      }),
      by: Person,
      plateId: Type.String({ format: 'uuid' }),
      matched: Type.Boolean({ description: 'The person picked the scheduler’s plate.' }),
    }),
    {
      description:
        'People’s picks on the printer while the scheduler wanted this, oldest first: from the ' +
        'decision (or the decisions it replaced) up to the start.',
    },
  ),
});

export interface SchedulerDecisionLogDeps {
  decisionLog: Pick<SchedulerDecisionLogRepository, 'list' | 'picks'>;
  printers: Pick<PrinterRepository, 'status'>;
  runs: Pick<PrintRunRepository, 'list' | 'labelled'>;
  plates: Pick<PlateRepository, 'names'>;
  /** Where printers stand, so a kiosk that shows part of the farm reads its own printers only. */
  farm: Pick<FarmRuntime, 'view'>;
}

/** A print run as the shadow comparison pairs it. */
interface RunStart extends ShadowStart {
  runId: string;
  plateName: string | null;
  source: 'manager' | 'printer' | 'external';
  startedBy: { userId: string; username: string } | null;
}

/** Everything; the log and the runs of one printer over 90 days stay small. */
const ALL = Number.MAX_SAFE_INTEGER;

/** The scheduler's decision log (M3 plan Task 7.3): what the engine wanted, printer by printer. */
export function schedulerDecisionLogRoutes(
  app: FastifyInstance,
  deps: SchedulerDecisionLogDeps,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.get(
    '/api/scheduler/decision-log',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags: ['scheduler'],
        description:
          'The scheduler’s decisions, newest first. An entry is written for a printer whenever ' +
          'its decision differs from its previous one: another plate, order or wait reason, a ' +
          'start time that moved by five minutes or more, or the printer left out. With the ' +
          'setting `schedulerMode` at `shadow` the engine decides on the farm’s data without ' +
          'acting, so the log shows what it would have done. Entries are kept 90 days.',
        querystring: Type.Object({
          printerId: Type.Optional(Type.String({ format: 'uuid' })),
          from: Type.Optional(
            Type.Unsafe<string>({
              type: 'string',
              format: 'date-time',
              description: 'Entries decided at or after this instant.',
            }),
          ),
          to: Type.Optional(
            Type.Unsafe<string>({
              type: 'string',
              format: 'date-time',
              description: 'Entries decided before this instant.',
            }),
          ),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 200 })),
        }),
        response: { 200: Type.Object({ entries: Type.Array(LoggedDecisionSchema) }) },
      },
    },
    async (request) => {
      const { printerId, from, to, limit } = request.query;
      const entries = await deps.decisionLog.list({
        limit: limit ?? 200,
        ...(printerId === undefined ? {} : { printerId }),
        ...(from === undefined ? {} : { from: new Date(from) }),
        ...(to === undefined ? {} : { to: new Date(to) }),
      });
      const shows = shownBy(request.principal);
      if (shows === null) return { entries };
      return {
        entries: entries.filter((entry) => {
          const view = deps.farm.view(entry.printerId);
          return view !== null && showsPrinter(shows, view);
        }),
      };
    },
  );

  api.get(
    '/api/printers/:id/shadow-comparison',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['scheduler'],
        description:
          'The shadow comparison of a printer: each start or wait the ' +
          'scheduler decided in the mode `shadow`, next to the start that followed it and how the ' +
          'two compare, newest first. A start belongs to the printer’s last decision before it. ' +
          'Left out: a decision a newer one replaced before anyone started, the current decision ' +
          'while nobody has started anything yet, and a wait nobody overrode. `from`, `to` and ' +
          '`limit` apply to the decisions. 404 `printer_not_found` for no such printer.',
        params: IdParams,
        querystring: Type.Object({
          from: Type.Optional(
            Type.Unsafe<string>({
              type: 'string',
              format: 'date-time',
              description: 'Decisions made at or after this instant.',
            }),
          ),
          to: Type.Optional(
            Type.Unsafe<string>({
              type: 'string',
              format: 'date-time',
              description: 'Decisions made before this instant.',
            }),
          ),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 200 })),
        }),
        response: { 200: Type.Object({ rows: Type.Array(ShadowRowSchema) }), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const printerId = request.params.id;
      if ((await deps.printers.status(printerId)) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const { from, to, limit } = request.query;
      // Entries after `to` still close the windows of the decisions before it.
      const entries = await deps.decisionLog.list({
        printerId,
        limit: ALL,
        ...(from === undefined ? {} : { from: new Date(from) }),
      });
      const since = entries.at(-1)?.decidedAt;
      if (since === undefined) return { rows: [] };
      const runs = await deps.runs.labelled(
        await deps.runs.list({ printerId, from: since, limit: ALL }),
      );
      const starts: RunStart[] = runs.map((run) => ({
        printerId,
        at: run.createdAt,
        plateId: run.plate?.id ?? null,
        runId: run.id,
        plateName: run.plate?.name ?? null,
        source: run.source,
        startedBy:
          run.startedBy === null || run.startedByName === null
            ? null
            : { userId: run.startedBy, username: run.startedByName },
      }));
      const picks = await deps.decisionLog.picks({ printerId, from: since, limit: ALL });
      const end = to === undefined ? null : new Date(to).getTime();
      const rows = shadowComparison(entries, starts, picks)
        .filter((row) => end === null || row.decision.decidedAt.getTime() < end)
        .reverse()
        .slice(0, limit ?? 200);
      const names = await deps.plates.names(
        rows.flatMap((row) => (row.decision.plateId === null ? [] : [row.decision.plateId])),
      );
      return {
        rows: rows.map(({ decision, start, match, picks }) => ({
          decidedAt: decision.decidedAt,
          scheduler: {
            kind: decision.kind as 'start' | 'wait',
            reason: decision.reason,
            plateId: decision.plateId,
            plateName: decision.plateId === null ? null : (names.get(decision.plateId) ?? null),
            heatAt: decision.heatAt,
          },
          started:
            start === null
              ? null
              : {
                  runId: start.runId,
                  at: start.at,
                  plateId: start.plateId,
                  plateName: start.plateName,
                  source: start.source,
                  startedBy: start.startedBy,
                },
          match,
          picks: picks.map((pick) => ({
            pickedAt: pick.pickedAt,
            kind: pick.kind,
            by: pick.by,
            plateId: pick.plateId,
            matched: pick.matched,
          })),
        })),
      };
    },
  );
}
