import {
  type Clock,
  currentVersion,
  type DecideInput,
  type Decision,
  type Presence,
  type PrinterView,
  type Queue,
  type QueueEnd,
  versionPrintS,
  walkOrder,
} from '@plastic-barrel/core';
import type { PlateRepository, PlateWithVersions, QueueRepository } from '@plastic-barrel/db';
import type { ForecastRunner } from './forecast-runner.ts';
import type { PlannedPart } from './order-forecast.ts';
import { FORECAST_AHEAD_MS, type ImagineDeps, playLocation } from './player-forecast.ts';
import type { PlayerSnapshot } from './player-input.ts';

export interface QueueOutlookDeps {
  queues: QueueRepository;
  plates: Pick<PlateRepository, 'list'>;
  farm: { view(id: string): PrinterView | null };
  clock: Clock;
  /** Runs the queue ends' forecast in slices and reuses one with the same inputs. */
  forecasts: ForecastRunner;
  /** The scheduler's snapshot of the farm, for the queue ends played forward (spec 11.2). */
  snapshot(): Promise<PlayerSnapshot>;
  /**
   * Who is at a location between two moments, for the 28 days the ends are played; left out, the
   * snapshot's two days.
   */
  presenceAt?(locationId: string, from: Date, until: Date): Promise<Presence[]>;
  /** What the scheduler would start on a printer now, as if it were ready (spec 10.2). */
  suggest(printerId: string): Promise<{ decision: Decision | null; input: DecideInput }>;
  /** Outside schedulers asked about imagined situations for the queue ends (spec 11.6i). */
  imagine?: ImagineDeps;
  /** Whether auto starts are on; while off, no queue has an end (spec 11.6c). On when left out. */
  autoStarts?: () => Promise<boolean>;
}

/** What the locations' forecasts say of some rows. */
export interface RowForecast {
  /**
   * When each row ends in its location's forecast (spec 9.5): the end of its last plate, or null
   * when it is not done within the 28 days. A row with nothing left to start is not here, nor is any
   * row while auto starts are off.
   */
  ends: Map<string, Date | null>;
  /**
   * The parts each row still has plates to start for: none once it reached its caps. A row nothing
   * plays is not here.
   */
  makes: Map<string, Set<string>>;
  /** The parts the plates planned for the rows make. */
  planned: PlannedPart[];
  /** By printer id, when the plate it prints now is ready; one nobody knows is not here. */
  ready: Map<string, Date>;
}

/** What the scheduler would take next on a printer, with what a screen needs to name it. */
export interface NextRowAnswer {
  decision: Decision | null;
  /** The snapshot it was decided on, for the names. */
  input: DecideInput;
  presenceEnd: Date | null;
}

/**
 * The plates a new row takes and their printing, on its first variant with a print time: enough
 * plates for the part that needs the most of them.
 */
function rowWork(
  row: { plateIds: string[]; targets: Record<string, number> },
  plates: ReturnType<typeof printable>,
): { plates: number; printS: number } {
  const plate = row.plateIds
    .map((id) => plates.get(id))
    .find((candidate) => candidate !== undefined && candidate.printS !== null);
  if (plate === undefined) return { plates: 0, printS: 0 };
  let count = 0;
  for (const [partId, target] of Object.entries(row.targets)) {
    const each = plate.yields[partId] ?? 0;
    if (target > 0 && each > 0) count = Math.max(count, Math.ceil(target / each));
  }
  return { plates: count, printS: count * (plate.printS ?? 0) };
}

/** Each plate's printable version and profile, for the versions the queues keep on printers. */
function printable(plates: PlateWithVersions[]): Map<
  string,
  {
    profileId: string;
    versionId: string | null;
    printS: number | null;
    yields: Record<string, number>;
  }
> {
  return new Map(
    plates.map((plate) => {
      const version = currentVersion(plate, plate.versions);
      return [
        plate.id,
        {
          profileId: plate.printerProfileId,
          versionId: version?.id ?? null,
          printS: version === null ? null : versionPrintS(version),
          yields: version?.yields ?? {},
        },
      ];
    }),
  );
}

/**
 * What the queues say ahead (scheduler rethink spec 10.2, 11.2, 14.1a): what the scheduler would
 * take next on a printer, each queue's end from playing the player forward, the forecast of "Put
 * into queue", and the versions the queues keep on printers.
 */
export class QueueOutlook {
  readonly #deps: QueueOutlookDeps;

  constructor(deps: QueueOutlookDeps) {
    this.#deps = deps;
  }

  /**
   * What the scheduler would start on a printer now (spec 10.2): the same `decide` the player runs,
   * asked for this printer as if it were ready, whatever the switch says.
   */
  /** Whether the farm knows the printer. */
  async knows(printerId: string): Promise<boolean> {
    return this.#deps.farm.view(printerId) !== null;
  }

  async nextRow(printerId: string): Promise<NextRowAnswer | null> {
    const view = this.#deps.farm.view(printerId);
    if (view === null) return null;
    const { decision, input } = await this.#deps.suggest(printerId);
    const presenceEnd = input.locations.get(view.location.id)?.presenceEnd ?? null;
    return { decision, input, presenceEnd };
  }

  /**
   * The plate versions the queues still need on these printers, which the printers' storage keeps
   * (spec 15.3): the printable version of every plate of a row that is not done, in the queues each
   * printer walks, when it fits the printer.
   */
  async protectedVersions(printerIds: readonly string[]): Promise<ReadonlySet<string>> {
    const kept = new Set<string>();
    if (printerIds.length === 0) return kept;
    const plates = printable(await this.#deps.plates.list());
    for (const printerId of printerIds) {
      const view = this.#deps.farm.view(printerId);
      if (view === null) continue;
      const walk = await this.#deps.queues.forPrinter(printerId);
      for (const queue of walkOrder(walk.own, walk.location, walk.ownOnly)) {
        for (const row of queue.rows) {
          if (row.done) continue;
          for (const plateId of row.plateIds) {
            const plate = plates.get(plateId);
            if (plate?.versionId != null && plate.profileId === view.profileId) {
              kept.add(plate.versionId);
            }
          }
        }
      }
    }
    return kept;
  }

  /**
   * The rough forecast of "Put into queue" (spec 9.3): how many plates and printer hours the new
   * rows take, and when they would start and end behind what the queue already holds.
   */
  async preview(
    queueId: string,
    rows: Array<{ plateIds: string[]; targets: Record<string, number> }>,
  ): Promise<{ plates: number; printS: number; startsAt: Date | null; endsAt: Date | null }> {
    const queue = await this.#deps.queues.get(queueId);
    const locationId =
      queue.owner.kind === 'location'
        ? queue.owner.id
        : await this.#deps.queues.locationOf(queue.owner.id);
    const siblings = await this.#deps.queues.list(queue.owner);
    const added = rows.map((row, index) => ({
      id: `preview-${index}`,
      queueId,
      orderId: null,
      group: Number.MAX_SAFE_INTEGER,
      position: index,
      plateIds: row.plateIds,
      targets: row.targets,
      rules: {},
      progress: Object.fromEntries(
        Object.entries(row.targets).map(([partId, target]) => [
          partId,
          { target, made: 0, printing: 0, left: target },
        ]),
      ),
      done: false,
    }));
    const before = await this.ends(siblings, locationId);
    const after = await this.ends(
      siblings.map((candidate) =>
        candidate.id === queueId
          ? { ...candidate, rows: [...candidate.rows, ...added] }
          : candidate,
      ),
      locationId,
    );
    const was = before.get(queueId);
    const will = after.get(queueId);
    // The plates and hours come from the rows themselves; whether and when the printers play them
    // is the forecast's.
    const plates = printable(await this.#deps.plates.list());
    const work = rows.map((row) => rowWork(row, plates));
    return {
      plates: work.reduce((sum, one) => sum + one.plates, 0),
      printS: work.reduce((sum, one) => sum + one.printS, 0),
      startsAt: was === undefined || was.plates === 0 ? this.#deps.clock.now() : was.at,
      endsAt: will?.at ?? null,
    };
  }

  /**
   * The end of each queue of a location or a printer (spec 14.1a): the player played forward on
   * the farm as it is now, with `queueList` in place of the stored queues of the same ids.
   * Queues without a row have no end, and nothing is played for them.
   */
  async ends(queueList: Queue[], locationId: string): Promise<Map<string, QueueEnd>> {
    const hasRows = queueList.some(({ rows }) => rows.length > 0);
    const played = hasRows ? await this.#play(locationId, queueList) : null;
    return new Map(
      queueList.map((queue) => [
        queue.id,
        played?.queueEnds.get(queue.id) ?? { at: null, plates: 0, printS: 0 },
      ]),
    );
  }

  /** What each row's location makes of it, played from now; `partIds` are the parts the row makes. */
  async rowForecast(
    rows: ReadonlyArray<{ rowId: string; locationId: string; partIds: readonly string[] }>,
  ): Promise<RowForecast> {
    const found: RowForecast = { ends: new Map(), makes: new Map(), planned: [], ready: new Map() };
    for (const locationId of new Set(rows.map((row) => row.locationId))) {
      const played = await this.#play(locationId, []);
      if (played === null) continue;
      const here = new Map(
        rows.filter((row) => row.locationId === locationId).map((row) => [row.rowId, row]),
      );
      for (const rowId of here.keys()) {
        const end = played.rowEnds.get(rowId);
        if (end !== undefined) found.ends.set(rowId, end);
      }
      for (const { id, done, progress } of [...played.snapshot.input.queues.values()].flatMap(
        (queue) => queue.rows,
      )) {
        const partIds = here.get(id)?.partIds;
        if (partIds === undefined) continue;
        const makes = partIds.filter((partId) => !done && (progress[partId]?.left ?? 0) > 0);
        if (makes.length === 0 || played.rowEnds.has(id)) found.makes.set(id, new Set(makes));
      }
      for (const { rowId, plateId, endsAt } of played.starts) {
        const row = here.get(rowId);
        if (row === undefined) continue;
        const yields = played.snapshot.input.plates.get(plateId)?.yields ?? {};
        for (const partId of row.partIds) {
          const count = yields[partId] ?? 0;
          if (count > 0) found.planned.push({ locationId, rowId, partId, count, endsAt });
        }
      }
      // A plate nobody clears, such as a pass of a file that repeats, is ready when it ends.
      const { waiting, busyUntil = [] } = played.snapshot;
      for (const [printerId, readyAt] of [...busyUntil, ...waiting]) {
        found.ready.set(printerId, readyAt);
      }
    }
    return found;
  }

  /** What `ends` and `rowForecast` play now: from when until when. */
  span(): { from: Date; until: Date } {
    const from = this.#deps.clock.now();
    return { from, until: new Date(from.getTime() + FORECAST_AHEAD_MS) };
  }

  /**
   * A location's forecast with `queueList` in place of stored queues, and the snapshot it was played
   * from; null while auto starts are off.
   */
  async #play(locationId: string, queueList: Queue[]) {
    const now = this.#deps.clock.now();
    // While auto starts are off no scheduler runs, and no queue has an end (spec 11.6c).
    if (!((await this.#deps.autoStarts?.()) ?? true)) return null;
    const [snapshot, presence] = await Promise.all([
      this.#deps.snapshot(),
      this.#deps.presenceAt?.(locationId, now, new Date(now.getTime() + FORECAST_AHEAD_MS)),
    ]);
    const forecast = await playLocation(
      this.#deps.forecasts,
      snapshot,
      locationId,
      {
        queues: queueList,
        until: new Date(snapshot.input.now.getTime() + FORECAST_AHEAD_MS),
        ...(presence === undefined ? {} : { presence }),
      },
      this.#deps.imagine,
    );
    return { ...forecast, snapshot };
  }
}
