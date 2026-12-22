import { type Clock, heatWithoutPrint } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { VisitForecast } from './events-client.ts';
import type { ChannelLink } from './links.ts';
import { type NextVisit, nextVisitsText, statusText, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * The answer to `/status` in a linked chat, in the language of its link (spec 4.8.4a): the
 * scheduler's mode, every printer's state and the next visits, or why not.
 */
export async function statusReply(
  client: Client,
  link: ChannelLink,
  clock: Clock,
): Promise<string> {
  const language = link.language;
  if (!link.permissions.includes('printers.view')) return text(language).noPrinters;
  const [{ data }, runs, scheduler, forecast] = await Promise.all([
    client.GET('/api/printers'),
    client.GET('/api/print-runs', { params: { query: { open: true } } }),
    client.GET('/api/scheduler/mode'),
    client.GET('/api/visits/forecast'),
  ]);
  if (data === undefined) return text(language).apiDown;
  const now = clock.now().toISOString();
  const printers = printerStatuses(data, runs.data, clock.now());
  // Without the mode the status goes out without its first line.
  const mode = scheduler.data?.mode ?? null;
  const status = statusText(language, link.timeZone, printers, now, mode);
  // Without the forecast the status goes out without its visits.
  if (forecast.data === undefined) return status;
  const locationId = link.settings?.locationId ?? null;
  const visits = nextVisitsOf(
    forecast.data,
    new Map(data.map((printer) => [printer.id, printer.name])),
    await peopleOf(client, forecast.data, locationId),
    locationId,
  );
  const next = nextVisitsText(language, link.timeZone, visits, now, forecast.data.onHold);
  return `${status}\n${next}`;
}

/**
 * The visits of the forecast with their people and printers named, at one location or, with
 * `locationId` null, at all. A name the maps lack reads "…".
 */
export function nextVisitsOf(
  forecast: VisitForecast,
  printers: ReadonlyMap<string, string>,
  people: ReadonlyMap<string, string>,
  locationId: string | null,
): NextVisit[] {
  return forecast.locations
    .filter((location) => locationId === null || location.locationId === locationId)
    .flatMap((location) => location.visits)
    .map((visit) => ({
      at: visit.at,
      people: visit.userIds.map((id) => people.get(id) ?? '…'),
      printers: visit.printers.map(({ printerId }) => printers.get(printerId) ?? '…'),
    }));
}

/** The usernames of the people the forecast expects, by user id, from the presence of their locations. */
async function peopleOf(
  client: Client,
  forecast: VisitForecast,
  locationId: string | null,
): Promise<Map<string, string>> {
  const locations = forecast.locations
    .filter((location) => locationId === null || location.locationId === locationId)
    .filter((location) => location.visits.some((visit) => visit.userIds.length > 0))
    .map((location) => location.locationId);
  const answers = await Promise.all(
    locations.map((id) => client.GET('/api/presence', { params: { query: { locationId: id } } })),
  );
  const names = new Map<string, string>();
  for (const stretch of answers.flatMap((answer) => answer.data ?? [])) {
    if (stretch.userId !== null && stretch.username !== null) {
      names.set(stretch.userId, stretch.username);
    }
  }
  return names;
}

/** What `printerStatuses` reads of a printer from `GET /api/printers`. */
type ListedPrinter = Parameters<typeof heatWithoutPrint>[0] & {
  id: string;
  bedLevel: { running: unknown };
};

/**
 * The printers of `GET /api/printers` with what `statusText` counts apart: stray heat, a start
 * under way and a bed measurement, from the open runs. Without the runs no heat can be told apart
 * from a start's, so none of it is stray. A printer's own preparation for a print is no stray heat.
 */
export function printerStatuses<P extends ListedPrinter>(
  printers: readonly P[],
  runs: ReadonlyArray<{ printerId: string | null; state: string }> | undefined,
  now: Date,
): Array<P & { strayHeat: boolean; waitsToStart: boolean; measuring: boolean }> {
  const open = runs === undefined ? null : new Set(runs.map((run) => run.printerId));
  const starting = waitingToStart(runs);
  return printers.map((printer) => ({
    ...printer,
    strayHeat: open !== null && heatWithoutPrint(printer, open.has(printer.id), now) === 'stray',
    waitsToStart: starting.has(printer.id),
    measuring: printer.bedLevel.running !== null,
  }));
}

/** Run states of a start under way that has not reached `printing`. */
const STARTING = new Set(['waiting_for_power', 'uploading', 'preheating', 'starting', 'unclear']);

/**
 * The printers waiting to start: a start under way that does not print yet, the scheduler's
 * included (it opens its run as it starts). A missing answer names none.
 */
export function waitingToStart(
  runs: ReadonlyArray<{ printerId: string | null; state: string }> | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const run of runs ?? []) {
    if (run.printerId !== null && STARTING.has(run.state)) ids.add(run.printerId);
  }
  return ids;
}
