import {
  addDays,
  type Clock,
  type ColourRule,
  type EndPlate,
  effectiveSettings,
  type LotFilament,
  localDate,
  localToInstant,
  type NextRow,
  nextRow,
  type OrderState,
  orderAccepts,
  type PassedOver,
  type PrinterView,
  presenceEndOf,
  printableVersion,
  type Queue,
  type RoughEnd,
  roughEnds,
  type Span,
  versionPrintS,
  walkOrder,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  OrderRepository,
  PlateRepository,
  PlateWithVersions,
  PrintRunRepository,
  QueueRepository,
} from '@plastic-barrel/db';
import type { SettingsService } from './settings.ts';
import type { ServerSpoolmanDirectory } from './spoolman-directory.ts';

/** How far the rough end looks for presence, and how far back for the share of time printing. */
const AHEAD_MS = 28 * 24 * 3600 * 1000;
const BUSY_WINDOW_MS = 14 * 24 * 3600 * 1000;

export interface QueueOutlookDeps {
  queues: QueueRepository;
  plates: Pick<PlateRepository, 'list'>;
  orders: Pick<OrderRepository, 'shelf'>;
  runs: Pick<PrintRunRepository, 'printedSeconds'>;
  farm: {
    view(id: string): PrinterView | null;
    views(): PrinterView[];
    locations(): Array<{ id: string; timeZone: string | null }>;
  };
  settings: Pick<SettingsService, 'farm'>;
  spoolman: Pick<ServerSpoolmanDirectory, 'filaments'>;
  /** Who is at a location between two moments, merged into windows. */
  presence(locationId: string, from: Date, to: Date): Promise<Span[]>;
  clock: Clock;
}

/** The next row of a printer with what a screen needs to name it. */
export interface NextRowAnswer {
  next: NextRow | null;
  passedOver: PassedOver[];
  presenceEnd: Date | null;
}

function endPlates(plates: PlateWithVersions[]): Map<string, EndPlate & { grams: number }> {
  return new Map(
    plates.map((plate) => {
      const version = printableVersion(plate.versions);
      return [
        plate.id,
        {
          id: plate.id,
          profileId: plate.printerProfileId,
          requiredTags: plate.requiredTags,
          versionId: version?.id ?? null,
          printS: version === null ? null : versionPrintS(version),
          yields: version?.yields ?? {},
          grams: version?.slots.reduce((sum, slot) => sum + slot.grams, 0) ?? 0,
        },
      ];
    }),
  );
}

/**
 * What the queues say ahead of the player (scheduler rethink spec 10.2, 14.1a, stage 4): the first
 * fitting row of a printer for the start window, and each queue's rough end.
 */
export class QueueOutlook {
  readonly #deps: QueueOutlookDeps;

  constructor(deps: QueueOutlookDeps) {
    this.#deps = deps;
  }

  /** The first fitting row of a printer, with the queues it passed over. */
  async nextRow(printerId: string): Promise<NextRowAnswer | null> {
    const { farm, queues, clock } = this.#deps;
    const view = farm.view(printerId);
    if (view === null) return null;
    const now = clock.now();
    const [walk, plateList, shelf, filaments, settings] = await Promise.all([
      queues.forPrinter(printerId),
      this.#deps.plates.list(),
      this.#deps.orders.shelf(),
      this.#deps.spoolman.filaments(),
      this.#deps.settings.farm(),
    ]);
    const plates = endPlates(plateList);
    const zone = zoneOf(
      farm.locations().find((location) => location.id === view.location.id) ?? { timeZone: null },
      effectiveSettings(settings, {}).timeZone,
    );
    const today = localDate(now, zone);
    const dayEnd = localToInstant(addDays(today, 1), '00:00', zone);
    const windows = await this.#deps.presence(
      view.location.id,
      now,
      new Date(now.getTime() + AHEAD_MS),
    );
    const presenceEnd = presenceEndOf(windows, now, dayEnd);
    const filamentId = view.spool?.filamentId ?? null;
    const remainingG = view.spool?.remainingG ?? null;
    const takes = (rules: Record<string, ColourRule[]>, orderId: string | null) => {
      if (filamentId === null) return true;
      const world = { ...shelf.world(orderId ?? ''), filaments };
      const loaded: LotFilament = { kind: 'filaments', filamentIds: [filamentId] };
      return Object.entries(rules).every(([partId, partRules]) => {
        const asked = Object.fromEntries(partRules.map((rule) => [rule.roleId, loaded]));
        return orderAccepts(
          { parts: [{ partId, margin: null, rules: partRules }] },
          partId,
          asked,
          world,
          shelf.namedOf,
        );
      });
    };
    const ordered = walkOrder(walk.own, walk.location, walk.ownOnly);
    const found = nextRow({
      now,
      printer: {
        profileId: view.profileId,
        tags: view.tags,
        takes: (row) => takes(row.rules, row.orderId),
        spoolLasts: (plateId) =>
          remainingG === null || remainingG >= (plates.get(plateId)?.grams ?? 0),
      },
      queues: ordered,
      plates,
      orders: new Map(shelf.orders.map((order) => [order.id, order.state as OrderState])),
      presenceEnd,
    });
    return { ...found, presenceEnd };
  }

  /**
   * The plate versions the queues still need on these printers, which the printers' storage keeps
   * (spec 15.3): the printable version of every plate of a row that is not done, in the queues each
   * printer walks, when it fits the printer.
   */
  async protectedVersions(printerIds: readonly string[]): Promise<ReadonlySet<string>> {
    const kept = new Set<string>();
    if (printerIds.length === 0) return kept;
    const plates = endPlates(await this.#deps.plates.list());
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
    return {
      plates: (will?.plates ?? 0) - (was?.plates ?? 0),
      printS: (will?.printS ?? 0) - (was?.printS ?? 0),
      startsAt: was === undefined || was.plates === 0 ? this.#deps.clock.now() : was.at,
      endsAt: will?.at ?? null,
    };
  }

  /** The rough end of each queue of a location or a printer (spec 14.1a). */
  async ends(queueList: Queue[], locationId: string): Promise<Map<string, RoughEnd>> {
    const { farm, clock } = this.#deps;
    const now = clock.now();
    const printers = farm.views().filter((view) => view.location.id === locationId);
    const [plateList, shelf, presence, printed] = await Promise.all([
      this.#deps.plates.list(),
      this.#deps.orders.shelf(),
      this.#deps.presence(locationId, now, new Date(now.getTime() + AHEAD_MS)),
      this.#deps.runs.printedSeconds(
        printers.map((view) => view.id),
        new Date(now.getTime() - BUSY_WINDOW_MS),
        now,
      ),
    ]);
    const elapsed = (printers.length * BUSY_WINDOW_MS) / 1000;
    const busyShare = elapsed === 0 || printed === 0 ? 1 : printed / elapsed;
    return roughEnds({
      now,
      queues: queueList,
      plates: endPlates(plateList),
      orders: new Map(shelf.orders.map((order) => [order.id, order.state as OrderState])),
      printersFor: (plate) =>
        printers.filter(
          (view) =>
            view.profileId === plate.profileId &&
            plate.requiredTags.every((tag) => view.tags.includes(tag)),
        ).length,
      presence,
      busyShare,
    });
  }
}
