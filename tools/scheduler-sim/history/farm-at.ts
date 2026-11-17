/**
 * Rebuilds the scheduler's input at one past moment from the farm's history. What the history does
 * not keep is approximated, and each approximation is named where it is made:
 *
 * - modes, needs-check latches, queues, order priorities and quantities, filament links and colour
 *   maps are today's, not those of the moment;
 * - a busy printer ends when its run really ended (a perfect ETA);
 * - a spool's remaining weight is known only for a spool that later ran out mid-print: what the
 *   prints between the moment and the runout used. Any other spool counts as enough (spec 8.2);
 * - a person's schedule counts from its last change, the staffed hours always, and everyone with a
 *   schedule may operate printers;
 * - a version's print time from history (spec 17.7) comes from the runs that completed by then;
 * - bed measurements and print blocks are left out.
 */
import {
  type EngineValues,
  effectiveSettings,
  freeMarks,
  type Hassle,
  markFree,
  type Presence,
  type PresenceChange,
  presenceWithBreaks,
  printTimeFromHistory,
  type RoleRule,
  type SchedulerInput,
  type SchedulerOrder,
  type SchedulerPlate,
  type SchedulerPrinter,
  type SchedulerPrinterState,
  type Settings,
  type SlotFeed,
  type SpareSpool,
  type Spool,
  standingCount,
  type WeeklyBreak,
  type WeeklyFreeHours,
  type WeeklyStretch,
} from '@plastic-barrel/core';
import type { History } from './history.ts';
import { hassleOf, type Marks, markFreeWindows, targetOf } from './marks.ts';

const HOUR_MS = 3_600_000;
const PRESENCE_LOOKBACK_MS = 24 * HOUR_MS;
const PRESENCE_SPAN_MS = 48 * HOUR_MS;

type Run = History['runs'][number];

const ms = (at: Date | null | undefined) => (at == null ? null : at.getTime());

/** The time a run reached a state, from `reached_at`. */
export function reached(run: Run, state: string): Date | null {
  const value = (run.reached_at as Record<string, string> | null)?.[state];
  return value === undefined ? null : new Date(value);
}

/** Whether a run put something on the bed: it reached printing. */
export function printed(run: Run): boolean {
  return reached(run, 'printing') !== null;
}

/**
 * When a run began to print. `reached_at` keeps the last time of each state, so after a pause its
 * `printing` is the resume; `starting` comes once, a moment before the first layer.
 */
export function printStart(run: Run): Date | null {
  return reached(run, 'starting') ?? reached(run, 'printing');
}

/** When a run ended: `reached_at.ended`, else open. */
export function endedAt(run: Run): Date | null {
  return reached(run, 'ended');
}

export function farmSettings(history: History): Settings {
  const farm = Object.fromEntries(history.farmSettings.map((row) => [row.key, row.value]));
  return effectiveSettings(farm as Partial<Settings>, {});
}

export function valuesOf(settings: Settings, marks: Marks = {}): EngineValues {
  return {
    intervalS: settings.visitIntervalMin * 60,
    toleranceS: settings.visitToleranceMin * 60,
    idleAllowance: settings.visitIdleAllowance,
    clearMinS: settings.clearMinS,
    clearMaxS: settings.clearMaxS,
    spoolChangeMaxS: settings.spoolChangeMaxS,
    visitCostS: (marks.visitCostMin ?? settings.visitCostMin) * 60,
  };
}

/** Pre-computed lookups over the history. */
export class Farm {
  readonly history: History;
  readonly marks: Marks;
  readonly settings: Settings;
  readonly runsByPrinter = new Map<string, Run[]>();
  /** For a spool that ran out mid-print: when, by spool id. */
  readonly runoutAt = new Map<string, Date>();

  constructor(history: History, marks: Marks = {}) {
    this.history = history;
    this.marks = marks;
    this.settings = farmSettings(history);
    for (const run of history.runs) {
      if (run.printer_id === null) continue;
      const list = this.runsByPrinter.get(run.printer_id) ?? [];
      list.push(run);
      this.runsByPrinter.set(run.printer_id, list);
    }
    for (const change of history.spoolChanges) {
      const before = this.spoolOfRun(change.run_id, change.slot, change.at.getTime() - 1);
      if (before === null || before === change.spool_id) continue;
      // The spool ran out when the print paused for it, which may be hours before the change.
      const run = history.runs.find((r) => r.id === change.run_id);
      const from = ms(run === undefined ? null : printStart(run)) ?? 0;
      const pauses = history.printerLog
        .filter(
          (row) =>
            row.printer_id === run?.printer_id &&
            row.condition === 'paused' &&
            row.raised_at.getTime() >= from &&
            row.raised_at.getTime() <= change.at.getTime(),
        )
        .map((row) => row.raised_at.getTime());
      this.runoutAt.set(
        before,
        new Date(pauses.length === 0 ? change.at.getTime() : Math.max(...pauses)),
      );
    }
  }

  /** The spool on a run's slot at `at`: the one it began with, then each change seen by then. */
  spoolOfRun(runId: string, slot: number, at: number): string | null {
    let spool =
      this.history.runSlots.find((s) => s.run_id === runId && s.slot === slot)?.spool_id ?? null;
    for (const change of this.history.spoolChanges) {
      if (change.run_id === runId && change.slot === slot && change.at.getTime() <= at) {
        spool = change.spool_id;
      }
    }
    return spool;
  }

  filamentOfSpool(spoolId: string): string | null {
    const slot = this.history.runSlots.find((s) => s.spool_id === spoolId);
    if (slot !== undefined) return slot.filament_id;
    return this.history.spoolChanges.find((c) => c.spool_id === spoolId)?.filament_id ?? null;
  }

  /** The material a filament's linked profiles name; '' when none links it. */
  materialOf(filamentId: string | null): string {
    const link = this.history.profileFilaments.find((l) => l.filament_id === filamentId);
    return this.history.filamentProfiles.find((p) => p.id === link?.profile_id)?.material ?? '';
  }

  gramsOf(versionId: string | null): number {
    return this.history.versionSlots
      .filter((s) => s.version_id === versionId)
      .reduce((sum, s) => sum + Number(s.grams), 0);
  }

  durationOf(versionId: string | null): number | null {
    return this.history.versions.find((v) => v.id === versionId)?.duration_s ?? null;
  }

  /**
   * Grams a spool still holds at `at`, known only when it ran out later: what the runs on it used
   * between `at` and the runout. A run counts in proportion to the time it printed on that spool.
   */
  remainingG(spoolId: string, at: number): number | null {
    const runout = ms(this.runoutAt.get(spoolId));
    if (runout === null || runout <= at) return null;
    let grams = 0;
    for (const run of this.history.runs) {
      const from = ms(printStart(run));
      if (from === null || run.printer_id === null) continue;
      const to = ms(endedAt(run)) ?? runout;
      // The time the run printed, pauses left out; a run that ended early used its share.
      const printing = (a: number, b: number) =>
        Math.max(0, b - a - this.pausedMs(run.printer_id as string, a, b));
      const total = Math.max(printing(from, to), (this.durationOf(run.version_id) ?? 0) * 1000);
      if (total === 0) continue;
      // Slices of the run on this spool, cut at `at` and at the runout.
      const cuts = [from, ...this.changeTimes(run.id), to];
      for (let i = 0; i + 1 < cuts.length; i += 1) {
        const a = cuts[i] as number;
        const b = cuts[i + 1] as number;
        if (this.spoolOfRun(run.id, 0, a) !== spoolId) continue;
        const lo = Math.max(a, at);
        const hi = Math.min(b, runout);
        if (hi <= lo) continue;
        grams += (this.gramsOf(run.version_id) * printing(lo, hi)) / total;
      }
    }
    return Math.round(grams);
  }

  /** How long the printer was paused between `from` and `to`, from its logged pauses. */
  pausedMs(printerId: string, from: number, to: number): number {
    return this.history.printerLog
      .filter((row) => row.printer_id === printerId && row.condition === 'paused')
      .reduce((sum, row) => {
        const lo = Math.max(from, row.raised_at.getTime());
        const hi = Math.min(to, row.cleared_at?.getTime() ?? to);
        return sum + Math.max(0, hi - lo);
      }, 0);
  }

  /**
   * The print time of a version from its runs that completed by `at` (17.7), skipping runs with
   * excluded objects: the printer's own print time where the farm kept it (`printed_s`, newer),
   * else from the first layer to the end, pauses and the printer's start mesh left out. Null
   * without such a run.
   */
  historyS(versionId: string, at: number): number | null {
    const printedS = this.history.runs.flatMap((run) => {
      if (run.version_id !== versionId || run.outcome !== 'complete' || run.printer_id === null)
        return [];
      const excluded = run.excluded_objects as unknown[] | null | undefined;
      if (Array.isArray(excluded) && excluded.length > 0) return [];
      const from = ms(printStart(run));
      const to = ms(endedAt(run));
      if (from === null || to === null || to > at) return [];
      if (typeof run.printed_s === 'number') return [run.printed_s];
      const s = (to - from - this.pausedMs(run.printer_id, from, to)) / 1000;
      return [Math.max(60, s - this.settings.startMeshMin * 60)];
    });
    return printTimeFromHistory(printedS);
  }

  changeTimes(runId: string): number[] {
    return this.history.spoolChanges.filter((c) => c.run_id === runId).map((c) => c.at.getTime());
  }

  /** The run that holds a printer at `at`: the last one created by then. */
  runAt(printerId: string, at: number): Run | null {
    const runs = this.runsByPrinter.get(printerId) ?? [];
    let found: Run | null = null;
    for (const run of runs) if (run.created_at.getTime() <= at) found = run;
    return found;
  }

  /** The run after `run` on its printer. */
  nextRun(run: Run): Run | null {
    const runs = this.runsByPrinter.get(run.printer_id ?? '') ?? [];
    return runs[runs.indexOf(run) + 1] ?? null;
  }

  /**
   * When the plate of a run was cleared: its settle, or the creation of the next run when that came
   * first (a start needs a cleared plate). Null while it waits; a run that never printed left
   * nothing to clear, so it is free at its end.
   */
  clearedAt(run: Run): Date | null {
    const ended = endedAt(run);
    if (ended === null) return null;
    if (!printed(run)) return ended;
    const next = this.nextRun(run);
    const settled = ms(run.settled_at);
    const nextAt = ms(next?.created_at);
    const at = Math.min(settled ?? Number.POSITIVE_INFINITY, nextAt ?? Number.POSITIVE_INFINITY);
    return Number.isFinite(at) ? new Date(at) : null;
  }

  /** The power source a printer draws from: its own, its place's, then its location's. */
  powerSourceOf(printerId: string): string | null {
    const printer = this.history.printers.find((p) => p.id === printerId);
    if (printer === undefined) return null;
    if (printer.power_source_id !== null) return printer.power_source_id;
    const place = this.history.places.find((p) => p.id === printer.place_id);
    if (place?.power_source_id != null) return place.power_source_id;
    const location = this.history.locations.find((l) => l.id === place?.location_id);
    return location?.power_source_id ?? null;
  }

  locationOf(printerId: string): string {
    const printer = this.history.printers.find((p) => p.id === printerId);
    const place = this.history.places.find((p) => p.id === printer?.place_id);
    return (
      place?.location_id ??
      this.history.locations.find((l) => l.is_default)?.id ??
      (this.history.locations[0]?.id as string)
    );
  }

  /** A logged condition on the printer that is raised at `at`. */
  conditionAt(printerId: string, condition: string, at: number): boolean {
    return this.history.printerLog.some(
      (row) =>
        row.printer_id === printerId &&
        row.condition === condition &&
        row.raised_at.getTime() <= at &&
        (row.cleared_at === null || row.cleared_at.getTime() > at),
    );
  }
}

/**
 * A printer's state at `at` from its runs. A printer with no run yet counts as offline, one taken
 * out of service counts from the clear of its last run.
 */
export function stateAt(farm: Farm, printerId: string, at: number): SchedulerPrinterState {
  const printer = farm.history.printers.find((p) => p.id === printerId);
  const run = farm.runAt(printerId, at);
  if (run === null) return { kind: 'unavailable', reason: 'offline' };
  const ended = ms(endedAt(run));
  if (ended === null || ended > at) {
    const start = ms(printStart(run));
    const durationMs = (farm.durationOf(run.version_id) ?? 0) * 1000;
    const paused = farm.conditionAt(printerId, 'paused', at);
    // A paused print ends, as the printer reports it, the time it has left after now (H13); a
    // print that was paused and resumed ends that much later too.
    const pausedMs = start === null ? 0 : farm.pausedMs(printerId, start, at);
    const printedMs = start === null ? 0 : at - start - pausedMs;
    const endsAt = paused
      ? at + Math.max(0, durationMs - printedMs)
      : (ended ?? (start ?? at) + durationMs + pausedMs);
    return {
      kind: 'busy',
      endsAt: new Date(endsAt),
      plateId: farm.history.versions.find((v) => v.id === run.version_id)?.plate_id ?? null,
      parts: Object.keys((run.yields as Record<string, number>) ?? {}),
      paused,
    };
  }
  const cleared = ms(farm.clearedAt(run));
  if (cleared === null || cleared > at) {
    return {
      kind: 'unavailable',
      reason: 'not_cleared',
      readyAt: new Date(ended + farm.settings.coolingMin * 60_000),
    };
  }
  if (printer?.mode === 'out_of_service' && farm.nextRun(run) === null) {
    return { kind: 'unavailable', reason: 'out_of_service' };
  }
  if (farm.conditionAt(printerId, 'klipper_shutdown', at)) {
    return { kind: 'unavailable', reason: 'error' };
  }
  return { kind: 'ready' };
}

/** The spool loaded on a printer at `at`: that of its last run, after the changes seen by then. */
export function spoolAt(farm: Farm, printerId: string, at: number, run: Run | null): Spool | null {
  const holder = run ?? farm.runAt(printerId, at);
  if (holder === null) return null;
  const spoolId = farm.spoolOfRun(holder.id, 0, at);
  if (spoolId === null) return null;
  const filamentId = farm.filamentOfSpool(spoolId);
  return {
    id: spoolId,
    filamentId,
    material: farm.materialOf(filamentId),
    colour: '',
    remainingG: farm.remainingG(spoolId, at),
    initialG: null,
    source: 'spoolman',
  };
}

/** A mark wins over the plate's own level (`plates.hassle`, newer); normal without either. */
function hassleOfPlate(farm: Farm, plate: History['plates'][number]): Hassle {
  return hassleOf(farm.marks, plate.name) ?? (plate.hassle as Hassle | undefined) ?? 'normal';
}

/** Plates as the scheduler saw them at `at`: the newest version made by then, with a known time. */
export function platesAt(farm: Farm, at: number): SchedulerPlate[] {
  const { history } = farm;
  return history.plates.flatMap((plate): SchedulerPlate[] => {
    if (plate.created_at.getTime() > at) return [];
    if (plate.archived_at !== null && plate.archived_at.getTime() <= at) return [];
    const version = history.versions
      .filter((v) => v.plate_id === plate.id && v.created_at.getTime() <= at)
      .filter((v) => v.files_deleted_at === null || v.files_deleted_at.getTime() > at)
      .sort((a, b) => b.number - a.number)[0];
    if (version === undefined || version.duration_s === null || version.bed_temp_c === null) {
      return [];
    }
    const slots = history.versionSlots.filter((s) => s.version_id === version.id);
    return [
      {
        id: plate.id,
        versionId: version.id,
        name: plate.name,
        profileId: plate.printer_profile_id,
        requiredTags: plate.required_tags,
        durationS: version.duration_s,
        historyS: farm.marks.historyTimes === false ? null : farm.historyS(version.id, at),
        hassle: hassleOfPlate(farm, plate),
        filamentG: slots.reduce((sum, s) => sum + Number(s.grams), 0),
        bedTempC: version.bed_temp_c,
        yields: Object.fromEntries(
          history.versionParts
            .filter((p) => p.version_id === version.id)
            .map((p) => [p.part_id, p.count]),
        ),
        slots: slots.map((s) => {
          const links = history.profileFilaments
            .filter((l) => l.profile_id === s.filament_profile_id)
            .map((l) => l.filament_id);
          return {
            slot: s.slot,
            compatibleFilamentIds: links.length === 0 ? null : links,
            material:
              history.filamentProfiles.find((p) => p.id === s.filament_profile_id)?.material ?? '',
            filamentG: Number(s.grams),
            feed: s.feed as SlotFeed,
          };
        }),
        roles: history.versionRoles
          .filter((r) => r.version_id === version.id)
          .map((r) => ({ partId: r.part_id, roleId: r.role_id, slot: r.slot })),
      },
    ];
  });
}

/**
 * When an order stopped asking for prints: the first `cancelled` movement on its batches for a
 * cancelled order, else never. A cancelled order without such a movement never counts.
 */
export function cancelledAt(farm: Farm, orderId: string): number | null {
  const order = farm.history.orders.find((o) => o.id === orderId);
  if (order?.state !== 'cancelled') return null;
  const batches = new Set(
    farm.history.batches.filter((b) => b.order_id === orderId).map((b) => b.id),
  );
  const times = farm.history.movements
    .filter((m) => m.reason === 'cancelled' && m.batch_id !== null && batches.has(m.batch_id))
    .map((m) => m.created_at.getTime());
  return times.length === 0 ? order.created_at.getTime() : Math.min(...times);
}

/** Parts a batch held at `at`: the movements of its lots up to then. */
export function haveAt(farm: Farm, batchId: string, partId: string, at: number): number {
  const lots = new Set(
    farm.history.lots
      .filter((l) => l.batch_id === batchId && l.part_id === partId)
      .map((l) => l.id),
  );
  return farm.history.movements
    .filter((m) => lots.has(m.lot_id) && m.created_at.getTime() <= at)
    .reduce((sum, m) => sum + m.delta, 0);
}

/**
 * Parts running prints will deliver to a batch at `at`: a run counts from its creation until its
 * parts land (its first `printed` movement or its settle), or until it ends without completing.
 */
export function runningAt(farm: Farm, batchId: string, partId: string, at: number): number {
  let count = 0;
  for (const line of farm.history.allocations) {
    if (line.batch_id !== batchId || line.part_id !== partId) continue;
    const run = farm.history.runs.find((r) => r.id === line.run_id);
    if (run !== undefined && runs(farm, run, at)) count += line.count;
  }
  return count;
}

/** Whether a run counts as running at `at`: created, and its parts not landed nor given up. */
function runs(farm: Farm, run: Run, at: number): boolean {
  if (run.created_at.getTime() > at) return false;
  const ended = ms(endedAt(run));
  const landed = farm.history.movements
    .filter((m) => m.run_id === run.id && m.reason === 'printed')
    .map((m) => m.created_at.getTime());
  const until =
    run.outcome !== null && run.outcome !== 'complete'
      ? (ended ?? Number.POSITIVE_INFINITY)
      : landed.length > 0
        ? Math.min(...landed)
        : (ms(run.settled_at) ?? Number.POSITIVE_INFINITY);
  return at < until;
}

/** A part's stock at `at`, whichever batch holds it (17.2): every movement of its lots by then. */
export function stockAt(farm: Farm, partId: string, at: number): number {
  const lots = new Set(farm.history.lots.filter((l) => l.part_id === partId).map((l) => l.id));
  return farm.history.movements
    .filter((m) => lots.has(m.lot_id) && m.created_at.getTime() <= at)
    .reduce((sum, m) => sum + m.delta, 0);
}

/** Parts of `partId` that running prints will deliver at `at`, allocated to an order or not. */
export function runningPartAt(farm: Farm, partId: string, at: number): number {
  return farm.history.runs.reduce((sum, run) => {
    const count = (run.yields as Record<string, number> | null)?.[partId] ?? 0;
    return count > 0 && runs(farm, run, at) ? sum + count : sum;
  }, 0);
}

/** The demand of a standing need at `at` from its stock target (17.2). */
function standingDemand(
  farm: Farm,
  order: History['orders'][number],
  at: number,
  targetKits: number,
): Array<{ partId: string; count: number; perKit: number }> {
  const lines =
    order.product_id === null
      ? [{ part_id: order.part_id as string, quantity: 1 }]
      : farm.history.bomLines.filter((b) => b.product_id === order.product_id);
  return lines.map((line) => ({
    partId: line.part_id,
    perKit: line.quantity,
    count: standingCount({
      targetKits,
      perKit: line.quantity,
      stock: stockAt(farm, line.part_id, at),
      running: runningPartAt(farm, line.part_id, at),
    }),
  }));
}

/** The roles' rules of an order's part, with named colours resolved through today's colour map. */
function rulesOf(farm: Farm, orderId: string, partId: string): RoleRule[] {
  const { history } = farm;
  return history.partRoles
    .filter((r) => r.part_id === partId)
    .map((role): RoleRule => {
      const rule = history.colourRules.find((r) => r.order_id === orderId && r.role_id === role.id);
      if (rule === undefined || rule.mode === 'any') {
        return { roleId: role.id, materials: rule?.materials ?? null, accepts: null, mixing: true };
      }
      const accepts =
        rule.mode === 'filament'
          ? rule.values.map((id) => [id])
          : rule.mode === 'named'
            ? rule.values.map((named) =>
                history.colourFilaments
                  .filter((c) => c.named_colour_id === named)
                  .map((c) => c.filament_id),
              )
            : null;
      return { roleId: role.id, materials: rule.materials, accepts, mixing: rule.mixing };
    });
}

/** How many of a part one kit of the order takes: its BOM quantity, 1 for an order of one part. */
function perKitOf(farm: Farm, order: History['orders'][number], partId: string): number {
  if (order.product_id === null) return 1;
  return (
    farm.history.bomLines.find((b) => b.product_id === order.product_id && b.part_id === partId)
      ?.quantity ?? 1
  );
}

/** Active orders at `at`, oldest first, with what their open batches still need. */
export function ordersAt(farm: Farm, at: number): SchedulerOrder[] {
  const { history } = farm;
  return history.orders.flatMap((order): SchedulerOrder[] => {
    if (order.created_at.getTime() > at) return [];
    const cancelled = cancelledAt(farm, order.id);
    if (cancelled !== null && cancelled <= at) return [];
    const target = targetOf(farm.marks, order.name);
    if (target !== undefined) {
      const demand = standingDemand(farm, order, at, target)
        .filter((part) => part.count > 0)
        .map((part) => ({ ...part, roles: rulesOf(farm, order.id, part.partId) }));
      if (demand.length === 0) return [];
      return [
        {
          id: order.id,
          name: order.name,
          queueId: order.queue_id,
          priority: order.priority,
          deadline: order.deadline,
          standing: true,
          // Orders have no level of their own for the runout limit yet; the printer's applies.
          runoutIdleMaxS: null,
          demand,
        },
      ];
    }
    const counts = new Map<string, number>();
    for (const batch of history.batches) {
      if (batch.order_id !== order.id || batch.opened_at.getTime() > at) continue;
      if (batch.closed_at !== null && batch.closed_at.getTime() <= at) continue;
      const parts = history.batchParts.filter((p) => p.batch_id === batch.id);
      const complete = parts.every((p) => haveAt(farm, batch.id, p.part_id, at) >= p.required);
      if (complete) continue;
      for (const part of parts) {
        const left =
          part.required +
          part.margin -
          haveAt(farm, batch.id, part.part_id, at) -
          runningAt(farm, batch.id, part.part_id, at);
        counts.set(part.part_id, (counts.get(part.part_id) ?? 0) + Math.max(0, left));
      }
    }
    const demand = [...counts]
      .filter(([, count]) => count > 0)
      .map(([partId, count]) => ({
        partId,
        count,
        perKit: perKitOf(farm, order, partId),
        roles: rulesOf(farm, order.id, partId),
      }));
    if (demand.length === 0) return [];
    return [
      {
        id: order.id,
        name: order.name,
        queueId: order.queue_id,
        priority: order.priority,
        deadline: order.deadline,
        standing: false,
        runoutIdleMaxS: null,
        demand,
      },
    ];
  });
}

function changeOf(row: History['changes'][number]): PresenceChange {
  const base = { userId: row.user_id ?? '', locationId: row.location_id };
  switch (row.kind) {
    case 'stay_until':
      return { kind: 'stay_until', ...base, until: row.at as Date };
    case 'leave_at':
      return { kind: 'leave_at', ...base, at: row.at as Date };
    case 'busy':
      return { kind: 'busy', ...base, at: row.at as Date };
    case 'not_coming':
      return {
        kind: 'not_coming',
        userId: row.user_id,
        locationId: row.location_id,
        from: row.from_at as Date,
        to: row.to_at as Date,
      };
    case 'free':
      return { kind: 'free', ...base, from: row.from_at as Date, to: row.to_at as Date };
    default:
      return { kind: 'coming', ...base, from: row.from_at as Date, to: row.to_at as Date };
  }
}

/** Weekly breaks of a schedule row (newer); none on a farm that had no breaks yet. */
function breaksOf(row: { breaks?: unknown } | undefined): WeeklyBreak[] {
  return Array.isArray(row?.breaks) ? (row.breaks as WeeklyBreak[]) : [];
}

/** Free hours of a schedule row (newer); none on a farm that had none yet. */
function freeHoursOf(row: { free_hours?: unknown } | undefined): WeeklyFreeHours[] {
  return Array.isArray(row?.free_hours) ? (row.free_hours as WeeklyFreeHours[]) : [];
}

/**
 * Presence at a location as it was known at `at`, built as the server builds it: the staffed hours,
 * the schedules and exceptions set by then and the changes said by then, each applied as of when
 * it was said, with the weekly breaks cut out and the free time marked: what people said they had
 * and the free hours of the weekly schedules. The
 * free stretches of the marks file go on top.
 */
export function presenceAt(farm: Farm, locationId: string, at: number): Presence[] {
  const { history, settings } = farm;
  const location = history.locations.find((l) => l.id === locationId);
  const zone = location?.time_zone ?? settings.timeZone;
  const from = new Date(at - PRESENCE_LOOKBACK_MS);
  const to = new Date(at + PRESENCE_SPAN_MS);
  const hours = history.hours.find((h) => h.location_id === locationId);
  const people = history.schedules
    .filter((s) => s.location_id === locationId && s.updated_at.getTime() <= at)
    .map((s) => ({
      userId: s.user_id,
      weekly: s.weekly as WeeklyStretch[],
      breaks: breaksOf(s),
      freeHours: freeHoursOf(s),
      mayOperate: true,
    }));
  const changes = history.changes
    .filter((row) => row.location_id === locationId && row.said_at.getTime() <= at)
    .map((row) => ({ ...changeOf(row), saidAt: row.said_at }));
  const { presence } = presenceWithBreaks(
    {
      locationId,
      zone,
      hours: [
        ...((hours?.weekly as WeeklyStretch[] | undefined) ?? []),
        ...(farm.marks.extraHours ?? []),
      ],
      hoursBreaks: breaksOf(hours),
      people,
      exceptions: history.exceptions
        .filter((e) => e.location_id === locationId && e.created_at.getTime() <= at)
        .map((e) => ({
          userId: e.user_id,
          date: e.date,
          kind: e.kind,
          ...(e.from_hhmm === null ? {} : { from: e.from_hhmm }),
          ...(e.to_hhmm === null ? {} : { to: e.to_hhmm }),
        })),
      changes,
      dropInS: settings.dropInMin * 60,
    },
    new Date(from.getTime() - 24 * HOUR_MS),
    new Date(to.getTime() + 24 * HOUR_MS),
    new Date(at),
  );
  const said = markFree(
    presence,
    freeMarks(
      { locationId, zone, people, changes, hoursFree: freeHoursOf(hours) },
      new Date(from.getTime() - 24 * HOUR_MS),
      new Date(to.getTime() + 24 * HOUR_MS),
    ),
  );
  return markFreeWindows(
    said.filter((p) => p.to.getTime() > at && p.from.getTime() < to.getTime()),
    farm.marks,
    zone,
  );
}

/**
 * Spools on hand: the history does not say, so one spare of every filament the farm ever printed
 * with, of unknown weight, is always there.
 */
export function spareSpools(farm: Farm): SpareSpool[] {
  const filaments = new Set(
    [...farm.history.runSlots, ...farm.history.spoolChanges].flatMap((s) =>
      s.filament_id === null ? [] : [s.filament_id],
    ),
  );
  return [...filaments].map((filamentId) => ({
    id: `spare:${filamentId}`,
    filamentId,
    material: farm.materialOf(filamentId),
    remainingG: null,
  }));
}

/** The last plate clear at the location before `at`, the closest thing to a recorded visit. */
export function lastVisitAt(farm: Farm, locationId: string, at: number): Date | null {
  let last: number | null = null;
  for (const run of farm.history.runs) {
    if (run.printer_id === null || farm.locationOf(run.printer_id) !== locationId) continue;
    if (!printed(run)) continue;
    const cleared = ms(farm.clearedAt(run));
    if (cleared !== null && cleared <= at && (last === null || cleared > last)) last = cleared;
  }
  return last === null ? null : new Date(last);
}

/**
 * The scheduler's input at `at`. `ready` printers are forced ready, with the spool of `spoolFrom`
 * when given: the run the person started next, whose spool is the one they loaded.
 */
export function inputAt(
  farm: Farm,
  at: number,
  ready: Map<string, Run | null> = new Map(),
): SchedulerInput {
  const { history, settings } = farm;
  const printers: SchedulerPrinter[] = history.printers
    .filter((p) => p.archived_at === null || p.archived_at.getTime() > at)
    .map((p) => {
      const source = farm.powerSourceOf(p.id);
      const forced = ready.has(p.id);
      return {
        id: p.id,
        name: p.name,
        locationId: farm.locationOf(p.id),
        placeId: p.place_id,
        tags: p.tags,
        profileId: p.profile_id,
        queueIds: history.queuePrinters.filter((q) => q.printer_id === p.id).map((q) => q.queue_id),
        power: source === null ? null : { sourceId: source, cost: settings.startCost },
        preheatS: settings.preheatMin * 60,
        startMeshS: settings.startMeshMin * 60,
        coolingS: settings.coolingMin * 60,
        spool: spoolAt(farm, p.id, at, ready.get(p.id) ?? null),
        state: forced ? { kind: 'ready' } : stateAt(farm, p.id, at),
        settings: {
          swapThresholdS: settings.swapThresholdMin * 60,
          swapStrategy: settings.swapStrategy,
          reservationMinSavingS: settings.reservationMinSavingMin * 60,
          runoutIdleMaxS: (farm.marks.runoutIdleMaxMin ?? settings.runoutIdleMaxMin) * 60,
        },
        measurement: null,
      };
    });
  const powerHolds = history.runs.flatMap((run) => {
    const heat = ms(reached(run, 'preheating'));
    if (heat === null || heat > at || run.printer_id === null) return [];
    const hot = ms(reached(run, 'starting')) ?? ms(reached(run, 'printing')) ?? ms(endedAt(run));
    if (hot !== null && hot <= at) return [];
    const source = farm.powerSourceOf(run.printer_id);
    if (source === null) return [];
    const to = hot ?? heat + settings.preheatMin * 60_000;
    return [{ sourceId: source, cost: settings.startCost, from: new Date(heat), to: new Date(to) }];
  });
  const zones: Record<string, string> = {};
  const lastVisit: Record<string, Date | null> = {};
  const presence: Presence[] = [];
  for (const location of history.locations) {
    zones[location.id] = location.time_zone ?? settings.timeZone;
    lastVisit[location.id] = lastVisitAt(farm, location.id, at);
    presence.push(...presenceAt(farm, location.id, at));
  }
  const people: SchedulerInput['people'] = {};
  const userIds = [...new Set(presence.flatMap((p) => (p.userId === null ? [] : [p.userId])))];
  userIds.forEach((id, index) => {
    people[id] = { name: `person ${index + 1}`, ...valuesOf(settings, farm.marks) };
  });
  return {
    now: new Date(at),
    printers,
    plates: platesAt(farm, at),
    queues: history.queues.map((q) => ({
      id: q.id,
      name: q.name,
      priority: q.priority,
      partsOrder: q.parts_order,
      printerIds: history.queuePrinters.filter((p) => p.queue_id === q.id).map((p) => p.printer_id),
    })),
    orders: ordersAt(farm, at),
    spareSpools: spareSpools(farm),
    powerSources: history.powerSources.map((s) => ({
      id: s.id,
      locationId: s.location_id,
      name: s.name,
      capacity: s.capacity,
    })),
    powerHolds,
    presence,
    people,
    farmValues: valuesOf(settings, farm.marks),
    lastVisitAt: lastVisit,
    zones,
    farmZone: settings.timeZone,
    blocks: [],
    runoutPolicy: settings.runoutPolicy,
    avoidRunoutsOn: {},
    blockMargin: { share: settings.blockMarginPct / 100, minS: settings.blockMarginMin * 60 },
    fullSpoolG: settings.fullSpoolG,
    deadlineMarginShare: settings.deadlineMarginPct / 100,
  };
}
