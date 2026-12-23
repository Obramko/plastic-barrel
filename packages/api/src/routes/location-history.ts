import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { PastSpool } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type, { type TSchema } from 'typebox';
import { fail } from '../errors.ts';
import { HISTORY_MAX_DAYS, type LocationHistory } from '../location-history.ts';
import { ErrorBody, IdParams, LoopPass } from '../schemas.ts';
import { Manual } from './print-runs.ts';

const DAY_MS = 86_400_000;

const Id = Type.String({ format: 'uuid' });
const Instant = Type.String({ format: 'date-time' });
const Nullable = <T extends TSchema>(schema: T, options = {}) =>
  Type.Union([schema, Type.Null()], options);

const Spool = Type.Object({
  spoolId: Nullable(Type.String()),
  filamentId: Nullable(Type.String()),
  manual: Manual,
});

const HistorySchema = Type.Object({
  from: Instant,
  to: Instant,
  oldestAt: Nullable(Instant, {
    description:
      'When the first print of the printers here was made, whatever the range asked for; null when none printed.',
  }),
  settled: Type.Boolean({
    description:
      'True when nothing in the range will change any more: it is over, every plate is cleared and nothing in it still lasts. Such an answer may be kept.',
  }),
  runs: Type.Array(
    Type.Object({
      printerId: Id,
      runId: Id,
      plateName: Type.String({
        description: 'The plate’s name, or the file’s for a print of no plate.',
      }),
      rowId: Nullable(Id),
      startedAt: Instant,
      printed: Type.Boolean({ description: 'False for a start that failed before it printed.' }),
      endedAt: Instant,
      outcome: Type.Union([
        Type.Literal('complete'),
        Type.Literal('cancelled'),
        Type.Literal('error'),
      ]),
      reason: Nullable(Type.String(), {
        description: 'Why it ended, as the farm or the printer said it.',
      }),
      cancelledBy: Nullable(Type.String(), {
        description: 'Who cancelled it from the farm; null when nobody did there.',
      }),
      slicedS: Nullable(Type.Integer(), {
        description: 'How long its plate version was sliced for, in seconds.',
      }),
      pauses: Type.Array(
        Type.Object({
          from: Instant,
          to: Instant,
          cause: Nullable(Type.Union([Type.Literal('runout'), Type.Literal('jam')])),
        }),
      ),
      spoolChanges: Type.Array(
        Type.Object({
          slot: Type.Integer(),
          at: Instant,
          from: Nullable(Spool, { description: 'What the slot held before, when known.' }),
          to: Spool,
        }),
        { description: 'The spools its slots changed to during the print, in order.' },
      ),
      clearedAt: Nullable(Instant, {
        description: 'When its plate was cleared; null while it waits and when nobody recorded it.',
      }),
      clearedBy: Nullable(Type.String(), { description: 'Who cleared it, when a person did.' }),
      waiting: Type.Boolean({ description: 'Its plate still waits on the printer.' }),
      parts: Nullable(Type.Object({ good: Type.Integer(), total: Type.Integer() }), {
        description:
          'How many parts came out good, of how many; null before the plate is cleared, while the count of its rejects is missing and for a print of no known parts.',
      }),
      loop: LoopPass,
    }),
    {
      description:
        'The prints that ended and whose time on the printer, from the start to the clearing, reaches into the range; each comes whole. The print going on is in the time bars.',
    },
  ),
  checks: Type.Array(
    Type.Object({
      printerId: Id,
      from: Instant,
      to: Nullable(Instant),
      reason: Nullable(Type.String()),
      by: Nullable(Type.String(), { description: 'Who confirmed it, when a person did.' }),
    }),
    { description: 'When printers waited for a check; `to` is null while one waits.' },
  ),
  offline: Type.Array(Type.Object({ printerId: Id, from: Instant, to: Nullable(Instant) }), {
    description: 'When the farm could not reach printers; `to` is null while it lasts.',
  }),
  restarts: Type.Array(
    Type.Object({
      printerId: Id,
      at: Instant,
      by: Nullable(Type.String(), {
        description: 'Who restarted it from the farm; null for a restart nobody sent from there.',
      }),
    }),
    { description: 'When Klipper restarted.' },
  ),
  presence: Type.Array(Type.Object({ from: Instant, to: Instant }), {
    description: 'When someone was at the location, by the presence calendar as it is now.',
  }),
});

/** The past of a location for the time bars (print history spec); `queues.view` reads it. */
export function locationHistoryRoutes(
  app: FastifyInstance,
  deps: {
    /** Null for a location the farm does not know. */
    history: (locationId: string, from: Date, to: Date) => Promise<LocationHistory | null>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const at = (date: Date) => date.toISOString();
  const maybe = (date: Date | null) => (date === null ? null : date.toISOString());
  const spool = ({ spoolId, filamentId, manual }: PastSpool) => ({ spoolId, filamentId, manual });

  api.get(
    '/api/locations/:id/history',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags: ['queues'],
        description:
          'What happened on the printers of a location in a range of time (print history spec): the prints that ended, their pauses, spool changes and clearing, the time printers waited for a check or were off the network, Klipper restarts and presence. It covers the printers there now, with their whole past. 400 when `to` is not after `from` or the range is longer than 31 days; 404 `location_not_found`.',
        params: IdParams,
        querystring: Type.Object({ from: Instant, to: Instant }),
        response: { 200: HistorySchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const from = new Date(request.query.from);
      const to = new Date(request.query.to);
      if (to <= from || to.getTime() - from.getTime() > HISTORY_MAX_DAYS * DAY_MS) {
        return reply
          .code(400)
          .send(
            fail(
              'invalid_request',
              `The range must be longer than 0 and at most ${HISTORY_MAX_DAYS} days`,
            ),
          );
      }
      const history = await deps.history(request.params.id, from, to);
      if (history === null) {
        return reply.code(404).send(fail('location_not_found', 'No such location'));
      }
      return {
        from: at(history.from),
        to: at(history.to),
        oldestAt: maybe(history.oldestAt),
        settled: history.settled,
        runs: history.runs.map((run) => ({
          ...run,
          startedAt: at(run.startedAt),
          endedAt: at(run.endedAt),
          clearedAt: maybe(run.clearedAt),
          pauses: run.pauses.map((pause) => ({ ...pause, from: at(pause.from), to: at(pause.to) })),
          spoolChanges: run.spoolChanges.map((change) => ({
            slot: change.slot,
            at: at(change.at),
            from: change.from === null ? null : spool(change.from),
            to: spool(change.to),
          })),
        })),
        checks: history.checks.map((check) => ({
          ...check,
          from: at(check.from),
          to: maybe(check.to),
        })),
        offline: history.offline.map((one) => ({ ...one, from: at(one.from), to: maybe(one.to) })),
        restarts: history.restarts.map((restart) => ({ ...restart, at: at(restart.at) })),
        presence: history.presence.map((window) => ({ from: at(window.from), to: at(window.to) })),
      };
    },
  );
}
