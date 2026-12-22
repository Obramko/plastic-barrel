import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, type FarmRuntime, type RejectGroup, rejectStats } from '@plastic-barrel/core';
import {
  type PlateRepository,
  type PrintRunRepository,
  type RejectReasonRepository,
  RejectReasonRuleError,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';

const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;
/** More than fit on a phone's screen would cost a person more than one tap. */
const MAX_REASONS = 20;
const MAX_NAME = 40;

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const Reason = Type.Object({
  id: Type.String({ format: 'uuid' }),
  key: Nullable(
    Type.Union(
      [
        Type.Literal('off_bed'),
        Type.Literal('stringing'),
        Type.Literal('layer_shift'),
        Type.Literal('wrong_colour'),
        Type.Literal('other'),
      ],
      { description: 'Which of the reasons a farm starts with it is; null for one it added.' },
    ),
  ),
  name: Nullable(
    Type.String({
      description: 'The name a person gave it; null means the client names `key` in its language.',
    }),
  ),
  archived: Type.Boolean({
    description: 'Taken off the list: no longer offered, kept for the runs that have it.',
  }),
});

const Counts = {
  prints: Type.Integer({ description: 'Prints that ended complete and were cleared.' }),
  rejectedPrints: Type.Integer({ description: 'Of them, those with rejects.' }),
  parts: Type.Integer({ description: 'Parts those prints made.' }),
  rejected: Type.Integer({ description: 'Of them, the rejected ones.' }),
};

const ReasonCounts = Type.Array(
  Type.Object({
    reasonId: Nullable(Type.String({ format: 'uuid' })),
    prints: Type.Integer(),
    rejected: Type.Integer(),
  }),
  { description: 'The most frequent first; `reasonId` null, last, is for prints with no reason.' },
);

const Group = Type.Object({ id: Type.String(), ...Counts, reasons: ReasonCounts });
const NamedGroup = Type.Object({ ...Group.properties, name: Type.String() });

/** The farm's reasons for rejects and the reject statistics (reject reasons spec 5). */
export function rejectRoutes(
  app: FastifyInstance,
  deps: {
    clock: Clock;
    farm: Pick<FarmRuntime, 'view'>;
    runs: Pick<PrintRunRepository, 'rejectRuns'>;
    plates: Pick<PlateRepository, 'list'>;
    rejectReasons: RejectReasonRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['print runs'];

  api.get(
    '/api/reject-reasons',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags,
        description:
          'Why parts are rejected: the farm’s list in its order, then the reasons taken off it.',
        response: { 200: Type.Array(Reason) },
      },
    },
    async () => deps.rejectReasons.list(),
  );

  api.put(
    '/api/reject-reasons',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        description:
          'Makes this the whole list of reasons, in this order. An item with an `id` keeps or puts back that reason under the given name (null for the translated name, which only a reason with a `key` has); an item without one is added; a reason left out is taken off the list and stays on the runs that have it. An empty list means nobody is asked. 400 `invalid_request` for an unknown id, an id twice, or no name where one is needed; nothing changes then.',
        body: Type.Object({
          reasons: Type.Array(
            Type.Object({
              id: Type.Optional(Type.String({ format: 'uuid' })),
              name: Nullable(Type.String({ minLength: 1, maxLength: MAX_NAME, pattern: '\\S' })),
            }),
            { maxItems: MAX_REASONS },
          ),
        }),
        response: { 200: Type.Array(Reason), 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return await deps.rejectReasons.replace(
          request.body.reasons.map((item) => ({ ...item, name: item.name?.trim() ?? null })),
          deps.clock.now(),
        );
      } catch (error) {
        if (!(error instanceof RejectReasonRuleError)) throw error;
        return reply.code(400).send(fail('invalid_request', error.message));
      }
    },
  );

  api.get(
    '/api/reject-stats',
    {
      config: { permission: 'rejects.view' },
      schema: {
        tags,
        description:
          'Rejected parts of the last `days` days, in all and by reason, printer, plate and Spoolman filament, over the prints that ended complete and were cleared. A group with no rejects is left out; the most rejected parts come first. A print of several filaments counts for each of them. Archived printers are left out of `printers` only, prints whose filament is not known out of `filaments` only.',
        querystring: Type.Object({
          days: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_DAYS, default: DEFAULT_DAYS }),
          ),
        }),
        response: {
          200: Type.Object({
            days: Type.Integer(),
            ...Counts,
            reasons: ReasonCounts,
            printers: Type.Array(NamedGroup),
            plates: Type.Array(NamedGroup),
            filaments: Type.Array(Group, { description: '`id` is the filament’s Spoolman id.' }),
          }),
        },
      },
    },
    async (request) => {
      const days = request.query.days ?? DEFAULT_DAYS;
      const since = new Date(deps.clock.now().getTime() - days * DAY_MS);
      const [runs, plates] = await Promise.all([deps.runs.rejectRuns(since), deps.plates.list()]);
      const stats = rejectStats(runs);
      const plateNames = new Map(plates.map((plate) => [plate.id, plate.name]));
      const named = (groups: RejectGroup[], nameOf: (id: string) => string | undefined) =>
        groups.flatMap((group) => {
          const name = nameOf(group.id);
          return name === undefined ? [] : [{ ...group, name }];
        });
      return {
        days,
        ...stats,
        printers: named(stats.printers, (id) => deps.farm.view(id)?.name),
        plates: named(stats.plates, (id) => plateNames.get(id)),
      };
    },
  );
}
