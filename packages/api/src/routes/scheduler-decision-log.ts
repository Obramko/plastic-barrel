import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { SchedulerDecisionLogRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DateTime } from '../schemas.ts';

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

export interface SchedulerDecisionLogDeps {
  decisionLog: Pick<SchedulerDecisionLogRepository, 'list'>;
}

/** The scheduler's decision log (M3 plan Task 7.3): what the engine wanted, printer by printer. */
export function schedulerDecisionLogRoutes(
  app: FastifyInstance,
  deps: SchedulerDecisionLogDeps,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.get(
    '/api/scheduler/decision-log',
    {
      config: { permission: 'printers.view' },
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
      return { entries };
    },
  );
}
