import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock, FarmRuntime } from '@plastic-barrel/core';
import type { PrinterStatsRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { PrinterStatsList } from '../schemas.ts';

const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;
const NO_TIME = { periodS: 0, printingS: 0, waitingS: 0, unavailableS: 0, idleS: 0 };
const NO_BED = { measureS: null, firstMm: null, lastMm: null };

export function printerStatsRoutes(
  app: FastifyInstance,
  deps: {
    farm: Pick<FarmRuntime, 'views'>;
    printerStats: PrinterStatsRepository;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/printer-stats',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          'What each printer of the farm did, for a page about its condition: its runs, failures and ' +
          'rejected parts in the last `days` days, its mileage overall, when a person last ' +
          'confirmed a check and when its configuration last changed, how it spent the period ' +
          '(printing, waiting for a person, unavailable, idle) and how its bed measurement and ' +
          'deviation went. Runs, failures and mileage ' +
          "also count the jobs of the printer's own history from before the farm followed it, " +
          'read once from the printer; rejected parts are the farm’s own. Archived printers are ' +
          'left out.',
        querystring: Type.Object({
          days: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_DAYS, default: DEFAULT_DAYS }),
          ),
        }),
        response: { 200: PrinterStatsList },
      },
    },
    async (request) => {
      const days = request.query.days ?? DEFAULT_DAYS;
      const now = deps.clock.now();
      const since = new Date(now.getTime() - days * DAY_MS);
      const [stats, time, beds] = await Promise.all([
        deps.printerStats.stats(since),
        deps.printerStats.time(since, now),
        deps.printerStats.bed(since),
      ]);
      return {
        days,
        items: deps.farm.views().map((view) => {
          const one = stats.get(view.id);
          return {
            printerId: view.id,
            ended: one?.ended ?? 0,
            failed: one?.failed ?? 0,
            parts: one?.parts ?? 0,
            rejected: one?.rejected ?? 0,
            prints: one?.prints ?? 0,
            printedS: one?.printedS ?? 0,
            filamentMm: one?.filamentMm ?? 0,
            lastCheckedAt: one?.lastCheckedAt ?? null,
            configChangedAt: one?.configChangedAt ?? null,
            time: time.get(view.id) ?? NO_TIME,
            bed: beds.get(view.id) ?? NO_BED,
          };
        }),
      };
    },
  );
}
