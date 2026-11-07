import {
  type Allocation,
  applyPresenceChange,
  type BlockedStretch,
  blockedStretches,
  type Decision,
  decide,
  forecastDeadlines,
  nextAtRisk,
  type Presence,
  type PresenceChange,
  type ReadyEntry,
  type SchedulerInput,
  type SchedulerOrder,
  type SchedulerPlate,
  type SchedulerPrinter,
  type SwapStrategy,
  visitsFor,
} from '@plastic-barrel/core';
import type { Scenario } from './scenario.ts';

/** How the scheduler is tuned for one run. */
export interface Strategy {
  name: string;
  /** Every printer's swap strategy; `priority_only` is priority alone. */
  swapStrategy: SwapStrategy;
  /** Every printer's threshold ("N"), in seconds. */
  swapThresholdS: number;
  lookahead: boolean;
  /**
   * Whether the scheduler learns of presence changes when they are announced. When false, people
   * still come and go as they said, but the plan keeps the presence it started with.
   */
  hearsChanges?: boolean;
}

export const STRATEGIES: Strategy[] = [
  {
    name: 'priority only',
    swapStrategy: 'priority_only',
    swapThresholdS: 2 * 3600,
    lookahead: false,
  },
  { name: 'idle rule', swapStrategy: 'step_by_step', swapThresholdS: 2 * 3600, lookahead: false },
  {
    name: 'idle rule + lookahead',
    swapStrategy: 'step_by_step',
    swapThresholdS: 2 * 3600,
    lookahead: true,
  },
];

export interface Metrics {
  strategy: string;
  /**
   * Printer-hours spent finished, paused for a spool or waiting for a start confirmation: waiting
   * for a person (spec 8.5).
   */
  idleHours: number;
  /** Printer-hours with a plate reserved and waiting: for a power slot, or for a later start. */
  startWaitHours: number;
  /** Printer-hours spent cleared with nothing it could print. */
  noWorkHours: number;
  prints: number;
  /** Visits at which someone cleared at least one printer. */
  visits: number;
  /** Those visits per person present at them; a shared visit counts for each. */
  visitsByOperator: Record<string, number>;
  /** Reserved plates the scheduler changed before their pre-heat began. */
  changedReservations: number;
  /** Printer-hours printing inside a block past its overrun: prints that ran longer than expected. */
  pastOverrunHours: number;
  /** Printer-hours cleared or reserved inside a block, which nobody could use. */
  blockedHours: number;
  /** Prints sent to a printer inside a block; must stay 0. */
  blockedStarts: number;
  runouts: number;
  missedDeadlines: string[];
  /** When the deadline forecast first flagged each order, by order id. */
  firstAtRisk: Record<string, Date>;
  /** The most units heating at once, per power source, next to its capacity. */
  powerPeaks: { source: string; peak: number; capacity: number }[];
}

interface Job {
  plate: SchedulerPlate;
  /** The lead order. */
  orderId: string;
  /** Who gets the plate's parts, as the engine chose them (scheduler spec 9.5). */
  allocation: Allocation;
  heatAt: number;
  printAt: number;
  endsAt: number;
  runoutAt: number | null;
  spoolAfterG: number;
  /** Reserved after a block that does not start by itself: it waits for a start confirmation. */
  awaitsConfirmation: boolean;
  /** When the printer began to need someone to confirm it, which calls a visit. */
  calledAt: number | null;
  confirmedAt: number | null;
}

interface Live {
  printer: SchedulerPrinter;
  status: 'ready' | 'reserved' | 'heating' | 'printing' | 'paused' | 'awaiting_clear';
  job: Job | null;
  spoolG: number;
}

const STEP_MS = 60_000;
/** How long a drop-in lasts when somebody announces one without a length; no scenario does. */
const DROP_IN_S = 20 * 60;

const date = (time: number) => new Date(time);

/** A small seeded generator (mulberry32), so every run of a scenario is the same. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Replays a scenario minute by minute. Printers finish, whoever is present clears them at the
 * visits, and whenever a printer becomes ready or someone announces a presence change, the engine
 * decides again for every ready printer and every reservation not yet heating, after the deadline
 * forecast has said which orders are at risk. Print times scatter around the estimate, so the plan
 * drifts the way a real one does. A plate that waits for a start confirmation after a block gets
 * it from the person at the first visit after the block ends; until then the printer counts as
 * idle.
 */
export function simulate(
  scenario: Scenario,
  strategy: Strategy,
  onDecisions?: (at: Date, decisions: Decision[], input: SchedulerInput) => void,
): Metrics {
  const next = random(scenario.seed);
  const { farm } = scenario;
  const start = scenario.start.getTime();
  const end = scenario.end.getTime();
  const locationId = scenario.printers[0]?.locationId ?? '';
  // What really happens, and what the scheduler believes.
  let actual: Presence[] = scenario.presence;
  let planned: Presence[] = scenario.presence;
  let lastVisit: number | null = null;
  const pendingChanges = [...(scenario.presenceChanges ?? [])].sort(
    (a, b) => a.at.getTime() - b.at.getTime(),
  );

  const orders: SchedulerOrder[] = scenario.orders.map((o) => ({
    ...o,
    demand: o.demand.map((part) => ({ ...part })),
  }));
  const doneAt = new Map<string, number>();
  const live: Live[] = scenario.printers.map((printer) => ({
    printer: {
      ...printer,
      settings: {
        ...printer.settings,
        swapStrategy: strategy.swapStrategy,
        swapThresholdS: strategy.swapThresholdS,
      },
    },
    status: 'ready',
    job: null,
    spoolG: printer.spool?.remainingG ?? farm.fullSpoolG,
  }));
  const peaks = new Map(farm.powerSources.map((s) => [s.id, 0]));
  const clearedVisits = new Map<number, string[]>();
  const firstAtRisk: Record<string, Date> = {};
  let atRisk = new Set<string>();
  let idleMin = 0;
  let startWaitMin = 0;
  let noWorkMin = 0;
  let prints = 0;
  let runouts = 0;
  let changedReservations = 0;
  let changed = true;
  let cause: PresenceChange | undefined;
  let pastOverrunMin = 0;
  let blockedMin = 0;
  let blockedStarts = 0;
  // Every printer's blocked stretches for the whole run.
  const blocked = new Map<string, BlockedStretch[]>(
    live.map((l) => [
      l.printer.id,
      blockedStretches(
        { printerId: l.printer.id, placeId: l.printer.placeId, locationId: l.printer.locationId },
        farm.blocks,
        { location: farm.zones[l.printer.locationId] ?? farm.farmZone, farm: farm.farmZone },
        scenario.start,
        scenario.end,
      ),
    ]),
  );
  const stretchOf = (id: string, t: number): BlockedStretch | undefined =>
    blocked.get(id)?.find((s) => s.from.getTime() <= t && (s.to === null || t < s.to.getTime()));

  const orderOf = (id: string) => orders.find((o) => o.id === id) as SchedulerOrder;
  const printingOf = (orderId: string) =>
    live.some(
      (l) =>
        l.job?.allocation.some((share) => share.orderId === orderId) === true &&
        (l.status === 'printing' || l.status === 'paused'),
    );
  /** The plate goes to the printer: each share leaves its order's remaining demand (I17). */
  const startPrint = (entry: Live, job: Job, t: number) => {
    entry.status = 'printing';
    if (stretchOf(entry.printer.id, t) !== undefined) blockedStarts += 1;
    for (const share of job.allocation) {
      const left = orderOf(share.orderId).demand;
      for (const [part, count] of Object.entries(share.parts)) {
        const entry = left.find((candidate) => candidate.partId === part);
        if (entry !== undefined) entry.count -= count;
      }
    }
  };
  const finish = (entry: Live, job: Job, t: number) => {
    entry.status = 'awaiting_clear';
    entry.spoolG = job.spoolAfterG;
    prints += 1;
    for (const { orderId } of job.allocation) {
      const order = orderOf(orderId);
      if (order.demand.every((part) => part.count <= 0) && !printingOf(orderId)) {
        doneAt.set(orderId, t);
      }
    }
  };

  /** When the printer needs a person, as a person on the farm can tell. */
  const readyOf = ({ printer, status, job }: Live): ReadyEntry[] => {
    if (job === null) return [];
    const need = (at: number, action: ReadyEntry['action']): ReadyEntry[] => [
      { id: printer.id, readyAt: date(at), action },
    ];
    if (job.calledAt !== null && job.confirmedAt === null) return need(job.calledAt, 'check');
    if (status === 'awaiting_clear' || status === 'printing') return need(job.endsAt, 'clear');
    return status === 'paused' && job.runoutAt !== null ? need(job.runoutAt, 'spool_change') : [];
  };

  const inputAt = (t: number): SchedulerInput => ({
    ...farm,
    now: date(t),
    printers: live.map((entry): SchedulerPrinter => {
      const spool =
        entry.printer.spool === null ? null : { ...entry.printer.spool, remainingG: entry.spoolG };
      const job = entry.job;
      if (job === null) return { ...entry.printer, spool, state: { kind: 'ready' } };
      if (entry.status === 'reserved' || entry.status === 'heating') {
        return {
          ...entry.printer,
          spool,
          state: {
            kind: 'reserved',
            plateId: job.plate.id,
            orderId: job.orderId,
            allocation: job.allocation,
            heatAt: date(job.heatAt),
            printAt: date(job.printAt),
            endsAt: date(job.printAt + job.plate.durationS * 1000),
            awaitsConfirmation: job.awaitsConfirmation,
            confirmedAt: job.confirmedAt === null ? null : date(job.confirmedAt),
            preheatSentAt: entry.status === 'heating' ? date(job.heatAt) : null,
          },
        };
      }
      const paused = entry.status === 'paused' && job.runoutAt !== null;
      return {
        ...entry.printer,
        spool,
        state: {
          kind: 'busy',
          // A paused print reports what it has left, as if it resumed now.
          endsAt: date(paused ? t + (job.endsAt - (job.runoutAt as number)) : job.endsAt),
          plateId: job.plate.id,
          parts: Object.keys(job.plate.yields),
          paused,
        },
      };
    }),
    orders: orders.map((o) => ({ ...o, demand: o.demand.map((part) => ({ ...part })) })),
    presence: planned,
    lastVisitAt: { [locationId]: lastVisit === null ? null : date(lastVisit) },
  });

  for (let t = start; t < end; t += STEP_MS) {
    // The loop wakes up now and then for printers waiting out a block.
    if ((t - start) % (10 * STEP_MS) === 0 && live.some((l) => l.status === 'ready')) {
      changed = true;
    }
    while (pendingChanges.length > 0 && (pendingChanges[0]?.at.getTime() ?? Infinity) <= t) {
      const { change } = pendingChanges.shift() as { at: Date; change: PresenceChange };
      actual = applyPresenceChange(actual, change, date(t), DROP_IN_S);
      if (strategy.hearsChanges ?? true) {
        planned = applyPresenceChange(planned, change, date(t), DROP_IN_S);
        changed = true;
        cause = change;
      }
    }

    for (const entry of live) {
      const job = entry.job;
      if (job === null) continue;
      if (entry.status === 'reserved' && t >= job.heatAt && !job.awaitsConfirmation) {
        entry.status = 'heating';
      }
      if (
        entry.status === 'reserved' &&
        job.awaitsConfirmation &&
        job.calledAt === null &&
        stretchOf(entry.printer.id, t) === undefined
      ) {
        // The block is over and the plate needs someone to confirm its start.
        job.calledAt = t;
      }
      if (entry.status === 'heating' && t >= job.printAt) startPrint(entry, job, t);
      if (entry.status === 'printing' && job.runoutAt !== null && t >= job.runoutAt) {
        entry.status = 'paused';
        runouts += 1;
      }
      if (entry.status === 'printing' && t >= job.endsAt) {
        finish(entry, job, t);
      }
    }
    // Real visits follow the plan of what really waits and of the prints about to end.
    const visit = visitsFor({
      presence: actual,
      farmValues: farm.farmValues,
      people: farm.people,
      ready: live.flatMap(readyOf),
      lastVisitAt: lastVisit === null ? null : date(lastVisit),
      now: date(t),
    })?.[0];
    if (visit !== undefined && visit.at.getTime() <= t) {
      const served = (): void => {
        clearedVisits.set(t, visit.userIds);
        lastVisit = t;
      };
      for (const entry of live) {
        const job = entry.job;
        if (entry.status === 'awaiting_clear') {
          entry.status = 'ready';
          entry.job = null;
          changed = true;
          served();
        } else if (job?.calledAt != null && job.confirmedAt === null) {
          job.confirmedAt = t;
          changed = true;
          served();
        } else if (entry.status === 'paused' && job !== null && job.runoutAt !== null) {
          // A fresh spool goes in and the print resumes where it stopped.
          job.endsAt += t - job.runoutAt;
          job.runoutAt = null;
          entry.status = 'printing';
          served();
        }
      }
    }

    if (changed) {
      changed = false;
      const input = inputAt(t);
      atRisk = nextAtRisk(atRisk, forecastDeadlines(input, { atRisk }));
      for (const id of atRisk) firstAtRisk[id] ??= date(t);
      const decisions = decide(input, {
        lookahead: strategy.lookahead,
        atRisk,
        ...(cause === undefined ? {} : { presenceChange: cause }),
      });
      cause = undefined;
      onDecisions?.(date(t), decisions, input);
      for (const decision of decisions) {
        const entry = live.find((l) => l.printer.id === decision.printerId) as Live;
        if (decision.kind !== 'start') {
          // A hold drops a reservation, and stops a bed that heats for one.
          if (entry.job !== null && (entry.status === 'reserved' || entry.status === 'heating')) {
            entry.job = null;
            entry.status = 'ready';
          }
          continue;
        }
        const old = entry.job;
        if (
          old !== null &&
          decision.replaces === null &&
          old.heatAt === decision.chosen.heatAt.getTime() &&
          old.awaitsConfirmation === decision.awaitsConfirmation
        ) {
          continue;
        }
        if (decision.replaces !== null) changedReservations += 1;
        const plate = farm.plates.find((p) => p.id === decision.chosen.plateId) as SchedulerPlate;
        const actualMs = plate.durationS * 1000 * (1 + (next() * 2 - 1) * scenario.jitter);
        const printAt = decision.chosen.printAt.getTime();
        const runsOut = entry.spoolG < plate.filamentG;
        entry.job = {
          plate,
          orderId: decision.chosen.orderId,
          allocation: decision.chosen.allocation,
          heatAt: decision.chosen.heatAt.getTime(),
          printAt,
          endsAt: printAt + actualMs,
          runoutAt: runsOut
            ? printAt + Math.floor((actualMs * entry.spoolG) / plate.filamentG)
            : null,
          spoolAfterG: runsOut
            ? farm.fullSpoolG - (plate.filamentG - entry.spoolG)
            : entry.spoolG - plate.filamentG,
          awaitsConfirmation: decision.awaitsConfirmation,
          calledAt: null,
          confirmedAt: null,
        };
        entry.status =
          entry.job.heatAt <= t && !decision.awaitsConfirmation ? 'heating' : 'reserved';
      }
    }

    for (const entry of live) {
      const id = entry.printer.id;
      const waiting =
        entry.status === 'awaiting_clear' ||
        entry.status === 'paused' ||
        (entry.status === 'reserved' && entry.job?.awaitsConfirmation === true);
      const stretch = stretchOf(id, t);
      if (
        (waiting || entry.status === 'ready' || entry.status === 'reserved') &&
        stretch !== undefined
      )
        blockedMin += 1;
      else if (waiting) idleMin += 1;
      else if (entry.status === 'reserved') startWaitMin += 1;
      else if (entry.status === 'ready') noWorkMin += 1;
      if (
        entry.status === 'printing' &&
        stretch !== undefined &&
        t >= stretch.from.getTime() + stretch.policy.overrunMin * 60_000
      ) {
        pastOverrunMin += 1;
      }
    }
    for (const source of farm.powerSources) {
      const load = live
        .filter(
          (l) =>
            l.status === 'heating' &&
            l.job !== null &&
            t < l.job.heatAt + l.printer.preheatS * 1000 &&
            l.printer.power?.sourceId === source.id,
        )
        .reduce((sum, l) => sum + (l.printer.power?.cost ?? 0), 0);
      peaks.set(source.id, Math.max(peaks.get(source.id) ?? 0, load));
    }
  }

  const visitsByOperator: Record<string, number> = {};
  for (const ids of clearedVisits.values()) {
    for (const id of ids) visitsByOperator[id] = (visitsByOperator[id] ?? 0) + 1;
  }
  return {
    strategy: strategy.name,
    idleHours: idleMin / 60,
    startWaitHours: startWaitMin / 60,
    noWorkHours: noWorkMin / 60,
    prints,
    visits: clearedVisits.size,
    visitsByOperator,
    changedReservations,
    pastOverrunHours: pastOverrunMin / 60,
    blockedHours: blockedMin / 60,
    blockedStarts,
    runouts,
    missedDeadlines: orders
      .filter((o) => o.deadline !== null && (doneAt.get(o.id) ?? Infinity) > o.deadline.getTime())
      .map((o) => o.name),
    firstAtRisk,
    powerPeaks: farm.powerSources.map((s) => ({
      source: s.name,
      peak: peaks.get(s.id) ?? 0,
      capacity: s.capacity,
    })),
  };
}
