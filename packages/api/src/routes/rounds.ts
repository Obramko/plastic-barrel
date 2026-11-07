import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type FarmRuntime, type ForecastVisit, visitForecast } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { SchedulerInputs } from '../scheduler-input.ts';
import { DateTime } from '../schemas.ts';

const ForecastPrinterSchema = Type.Object({
  printerId: Type.String(),
  readyAt: DateTime,
  action: Type.Union([Type.Literal('clear'), Type.Literal('spool_change')]),
  doneAt: DateTime,
  likelyNext: Type.Union(
    [
      Type.Object({ plateId: Type.String(), orderId: Type.String(), endsAt: DateTime }),
      Type.Null(),
    ],
    { description: 'The plate the printer would take next; `null` until queued work exists.' },
  ),
});

const ForecastRoundSchema = Type.Object({
  locationId: Type.String(),
  at: DateTime,
  latestAt: DateTime,
  userIds: Type.Array(Type.String(), {
    description:
      'The people present when the round begins; empty for a round of the staffed hours.',
  }),
  printers: Type.Array(ForecastPrinterSchema, {
    description: 'What each printer needs in this round, in the order a person walks them.',
  }),
});

export const RoundForecastSchema = Type.Object({
  locations: Type.Array(
    Type.Object({ locationId: Type.String(), rounds: Type.Array(ForecastRoundSchema) }),
  ),
  advice: Type.Record(
    Type.String(),
    Type.Object({
      advice: Type.Union([
        Type.Literal('change_now'),
        Type.Literal('leave_it'),
        Type.Literal('none'),
      ]),
      idleS: Type.Integer(),
      runoutAt: Type.Union([DateTime, Type.Null()]),
    }),
    { description: 'Runout advice by printer id.' },
  ),
  onHold: Type.Boolean({
    description:
      'A clearing hold is in force: nobody is called to the farm, so the rounds are not walked ' +
      'until it ends (spec 4.2.15).',
  }),
  computedAt: DateTime,
});

/** The planned visits under their old name, and whether a clearing hold calls them off. */
export interface ForecastOut {
  locations: Array<{ locationId: string; rounds: ForecastVisit[] }>;
  advice: ReturnType<typeof visitForecast>['advice'];
  onHold: boolean;
  computedAt: Date;
}

/** The forecast of the farm's visits as of now, with the queue not yet part of it. */
export async function currentForecast(
  inputs: SchedulerInputs,
  farm: Pick<FarmRuntime, 'hold'>,
): Promise<ForecastOut> {
  const { locations, ...forecast } = visitForecast(await inputs.build(), []);
  return {
    ...forecast,
    locations: locations.map(({ locationId, visits }) => ({ locationId, rounds: visits })),
    onHold: farm.hold() !== null,
  };
}

/**
 * What a client would notice in a forecast: the rounds and their printers, with times to the
 * minute and without `computedAt`. An estimate that moves by seconds, such as a first round that
 * starts now, keeps the same key, so a ticking clock does not resend it.
 */
export function forecastKey(forecast: ForecastOut): string {
  return JSON.stringify(
    { locations: forecast.locations, advice: forecast.advice, onHold: forecast.onHold },
    function (this: Record<string, unknown>, key, value) {
      const raw = this[key];
      return raw instanceof Date ? Math.round(raw.getTime() / 60_000) : value;
    },
  );
}

/**
 * The rounds ahead per location (scheduler spec 2.3): when a person comes and which printers they
 * will find ready, in walk order.
 */
export function roundRoutes(
  app: FastifyInstance,
  deps: { rounds: SchedulerInputs; farm: Pick<FarmRuntime, 'hold'> },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.get(
    '/api/rounds',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['rounds'],
        description:
          'The rounds ahead at every location with printers: when each begins, the latest time ' +
          'a print can end and still be cleared in it, who is present, and the printers a person ' +
          'finds there (the plates they clear or the spools they change) in walk order with ' +
          'when each is done. Built from the printers’ state and the presence of the next 48 ' +
          'hours; it holds no plates or orders yet. `onHold` says a clearing hold calls them off. ' +
          'The event stream sends a `rounds` message ' +
          'when it changes.',
        response: { 200: RoundForecastSchema },
      },
    },
    async () => currentForecast(deps.rounds, deps.farm),
  );
}
