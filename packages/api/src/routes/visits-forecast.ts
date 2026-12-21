import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  effectiveSettings,
  type FarmRuntime,
  type ForecastVisit,
  visitForecast,
  visitReadyOf,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import type { SchedulerInputs } from '../scheduler-input.ts';
import { DateTime } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { type VisitStartsDeps, withPlayerStarts } from '../visit-forecast-starts.ts';

const ForecastPrinterSchema = Type.Object({
  printerId: Type.String(),
  readyAt: DateTime,
  action: Type.Union([Type.Literal('clear'), Type.Literal('spool_change'), Type.Literal('look')], {
    description:
      'What the person does there: clear the plate (or check the printer), change the spool of a ' +
      'print paused for one, or look at a print paused for a reason the farm does not know as a ' +
      'runout (scheduler spec 4.13).',
  }),
  doneAt: DateTime,
  likelyNext: Type.Union(
    [
      Type.Object({
        plateId: Type.String(),
        orderId: Type.Union([Type.String(), Type.Null()], {
          description: 'The order of the plate’s queue row; null for a row of no order.',
        }),
        endsAt: DateTime,
      }),
      Type.Null(),
    ],
    {
      description:
        'For a plate cleared: the plate the queue player starts on the printer after this visit, ' +
        'as its forecast plays it; `null` when nothing follows, for other actions, and while auto ' +
        'starts are off.',
    },
  ),
});

const ForecastVisitSchema = Type.Object({
  locationId: Type.String(),
  opensAt: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description:
      'The first ready time the visit takes, or the start of the presence window when that ' +
      'lies before it.',
  }),
  at: Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    description: 'When a person is called; every `doneAt` of the visit follows it.',
  }),
  windowEndsAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the stretch of presence the visit belongs to ends.',
  }),
  userIds: Type.Array(Type.String(), {
    description: 'The people present at `at`; empty for a visit of the staffed hours.',
  }),
  printers: Type.Array(ForecastPrinterSchema, {
    description: 'What each printer needs on this visit, in the order a person walks them.',
  }),
});

export const VisitForecastSchema = Type.Object({
  locations: Type.Array(
    Type.Object({
      locationId: Type.String(),
      visits: Type.Array(ForecastVisitSchema, {
        description:
          'The planned visits, soonest first. Empty at a location without presence data, and ' +
          'when nothing is ready inside a known stretch of presence.',
      }),
    }),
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
    {
      description:
        'Runout advice by printer id, for each running print whose spool runs out before it ends: ' +
        'from the earliest moment of the runout estimate and the visit that would change the spool.',
    },
  ),
  onHold: Type.Boolean({
    description:
      'A clearing hold is in force: nobody is called to the farm, so the visits are not walked ' +
      'until it ends (spec 4.2.15).',
  }),
  computedAt: DateTime,
});

/** A planned visit as the API sends it. */
type VisitOut = Omit<ForecastVisit, 'latestAt'>;

/** The planned visits, and whether a clearing hold calls them off. */
export interface ForecastOut {
  locations: Array<{ locationId: string; visits: VisitOut[] }>;
  advice: ReturnType<typeof visitForecast>['advice'];
  onHold: boolean;
  computedAt: Date;
}

/** What the forecast of the farm's visits is made from. */
export interface ForecastDeps {
  /** The visit input: printers with their own values, presence and the visit values. */
  schedulerInputs: Pick<SchedulerInputs, 'visitInput'>;
  /** The hold, and the printers' views with their spool runout estimates. */
  farm: Pick<FarmRuntime, 'hold' | 'views' | 'view'>;
  blocks: Pick<PrintBlocks, 'inForce'>;
  settings: Pick<SettingsService, 'farm'>;
  /** The queue player's starts; without them the forecast holds only what waits now. */
  starts?: VisitStartsDeps;
}

/**
 * The forecast of the farm's visits as of now: the plates and checks that wait or will, and with
 * `starts` the plates the queue player will start.
 */
export async function currentForecast(deps: ForecastDeps): Promise<ForecastOut> {
  const { blockedPrintsCall } = effectiveSettings(await deps.settings.farm(), {});
  const runouts = deps.farm
    .views()
    .flatMap((view) =>
      view.spoolRunout == null ? [] : [{ printerId: view.id, at: view.spoolRunout.from }],
    );
  const input = await deps.schedulerInputs.visitInput();
  const options = {
    blocks: deps.blocks.inForce(),
    blockedPrintsCall: blockedPrintsCall === 'on',
  };
  const { locations: now, ...forecast } = visitForecast(input, { ...options, runouts });
  const locations =
    deps.starts === undefined
      ? now
      : await withPlayerStarts(deps.starts, input, visitReadyOf(input, options), now);
  return {
    ...forecast,
    locations: locations.map(({ locationId, visits }) => ({
      locationId,
      visits: visits.map(({ latestAt: _, ...visit }) => visit),
    })),
    onHold: deps.farm.hold() !== null,
  };
}

/**
 * What a client would notice in a forecast: the visits and their printers, with times to the minute
 * and without `computedAt`. A visit that is due stands at `now` and moves with it, and so do its
 * walk and the times of the visits after it, which count from it. They stay out, and a time that
 * has passed reads the same as now, so a ticking clock does not resend the forecast. The visit
 * coming due does, once.
 */
export function forecastKey(forecast: ForecastOut): string {
  const { computedAt } = forecast;
  const time = (at: Date) => (at <= computedAt ? 'now' : Math.round(at.getTime() / 60_000));
  const locations = forecast.locations.map(({ locationId, visits }) => {
    let moving = false;
    return {
      locationId,
      visits: visits.map(({ at, opensAt, printers, ...visit }) => {
        const known = !moving && at > computedAt;
        moving = !known;
        return {
          ...visit,
          opensAt: time(opensAt),
          at: known ? time(at) : 'now',
          printers: printers.map(({ doneAt, readyAt, ...printer }) => ({
            ...printer,
            readyAt: time(readyAt),
            ...(known ? { doneAt: time(doneAt) } : {}),
          })),
        };
      }),
    };
  });
  return JSON.stringify(
    { locations, advice: forecast.advice, onHold: forecast.onHold },
    function (this: Record<string, unknown>, key, value) {
      const raw = this[key];
      return raw instanceof Date ? Math.round(raw.getTime() / 60_000) : value;
    },
  );
}

/**
 * The planned visits per location (scheduler spec 2.3): when a person is called and which printers
 * they find, in walk order.
 */
export function visitForecastRoutes(app: FastifyInstance, deps: ForecastDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.get(
    '/api/visits/forecast',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags: ['printers'],
        description:
          'The planned visits of every location with printers: when a person is called, who is ' +
          'present then, and the printers they find (the plates they clear or the spools they ' +
          'change) in walk order with when each is done. A visit exists only when something is ' +
          'ready; a ready time after the last known stretch of presence has none. Planned with ' +
          'the values of the people on shift, from the printers’ state and the presence of the ' +
          'next 48 hours. While auto starts are on it also holds the plates the queue player will ' +
          'start on printers in auto, played forward from its last run, and the visits that clear ' +
          'them. A location without presence data has ' +
          'an empty list. A printer a print block leaves out of `GET /api/visit` is left out ' +
          'here too. `onHold` says a clearing hold calls them off. The event stream sends a ' +
          '`visits` message when it changes. A kiosk that shows part of the farm gets no visits, which ' +
          'are planned for the whole farm, and the runout advice of its own printers only.',
        response: { 200: VisitForecastSchema },
      },
    },
    async (request) => {
      const forecast = await currentForecast(deps);
      const shows = shownBy(request.principal);
      if (shows === null) return forecast;
      // The visits name printers of every location, so a narrowed kiosk reads none of them, as in
      // its event stream; the runout advice of its own printers is still its to show.
      const shown = (printerId: string) => {
        const view = deps.farm.view(printerId);
        return view !== null && showsPrinter(shows, view);
      };
      return {
        ...forecast,
        locations: [],
        advice: Object.fromEntries(Object.entries(forecast.advice).filter(([id]) => shown(id))),
      };
    },
  );
}
