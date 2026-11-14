/**
 * Replays every print start in a farm's history through the scheduler engine and compares it with
 * what the engine would have chosen: for the printer the person started, the plate and the time;
 * for the plate the person started, the printer the engine would have given it to; and why the two
 * differ (main spec 8.6). Starts made in the manager and on the printer itself count alike.
 *
 * Each start is decided at up to two moments: when its printer became free (its previous plate
 * cleared) and just before the start. The verdict comes from the start moment, where the farm is
 * as the person saw it; the free moment says when the engine would have started.
 */
import {
  candidatesFor,
  type Decision,
  decide,
  demandOf,
  explain,
  type Option,
  type PassedOver,
  type SchedulerInput,
  waitReasonFor,
} from '@plastic-barrel/core';
import { type Farm, inputAt, printed, printStart } from './farm-at.ts';
import type { History } from './history.ts';

type Run = History['runs'][number];

/** Starts closer than this to the free moment are decided once, at the start. */
const SAME_MOMENT_MS = 60_000;

/** Two plates whose idle times differ by less than this count as a tie-break (15 min). */
export const TIE_S = 15 * 60;

/**
 * How the engine's choice for the person's printer relates to the person's start.
 *
 * - `agree`: the engine starts the same plate.
 * - `same_parts`: another plate with the same parts.
 * - `other_plate`: another plate; `reason` says why the person's lost (`priority`, `idle_swap`,
 *   `idle`, `tie_break`, `hassle_busy`, `runout_unattended`, `kept_reservation`).
 * - `engine_waits`: the engine starts nothing on that printer; `reason` is its wait reason.
 * - `not_offered`: the person's plate is none of the engine's options; `reason` says why
 *   (`plate_unprintable`, `profile_mismatch`, `no_orders`, `part_in_no_order`, `demand_met`,
 *   `not_candidate:<wait reason>`, `taken_by_other_printers`, ...).
 * - `no_plate`: the start printed a file the catalog does not know, so there is nothing to compare.
 */
export type Verdict =
  | 'agree'
  | 'same_parts'
  | 'other_plate'
  | 'engine_waits'
  | 'not_offered'
  | 'no_plate';

/** What the engine does with one printer at one moment. */
export type EngineChoice =
  | {
      kind: 'start';
      plateId: string;
      orderId: string;
      /** Why it won (scheduler spec 11.1). */
      rule: string;
      heatAt: string;
      printAt: string;
      endsAt: string;
      idleS: number;
    }
  | { kind: 'wait'; reason: string }
  | { kind: 'measure'; reason: string }
  | { kind: 'none' };

export interface Moment {
  label: 'free' | 'start';
  at: string;
  choice: EngineChoice;
  /** The engine's explanation of its choice for the printer (scheduler spec 11). */
  explanation: string[];
  /** The person's plate among the printer's options: its idle time and why it lost, if it did. */
  personsOption: {
    idleS: number;
    costS: number;
    passed: PassedOver['reason'] | null;
    savedS: number;
  } | null;
  /** Why the person's plate was not among the printer's options, or null when it was. */
  missing: string | null;
  /** A printer the engine gives the person's plate to at this moment, other than this one. */
  plateElsewhere: { printerId: string; printAt: string } | null;
}

export interface StartComparison {
  runId: string;
  printerId: string;
  printerName: string;
  /** Where the start came from: `manager`, or the printer itself. */
  source: string;
  startedBy: string | null;
  outcome: string | null;
  plateId: string | null;
  plateName: string;
  /** When the printer became free for this start, null for its first run or an open previous one. */
  freeAt: string | null;
  startAt: string;
  /** When the print began (first layer), null when it never did. */
  printedAt: string | null;
  moments: Moment[];
  verdict: Verdict;
  /** What lies behind the verdict; null for `agree` and `same_parts`. */
  reason: string | null;
  /**
   * How much later the person started than the engine would have heated, seconds: the start
   * against the engine's heat time at the free moment; null when it starts nothing then.
   */
  lateS: number | null;
}

export interface Replay {
  orders: Array<{ id: string; name: string; priority: number }>;
  plates: Array<{ id: string; name: string; parts: string[] }>;
  printers: Array<{ id: string; name: string }>;
  starts: StartComparison[];
}

const iso = (at: Date | null | undefined) => (at == null ? null : at.toISOString());

function plateOf(farm: Farm, run: Run): string | null {
  return farm.history.versions.find((v) => v.id === run.version_id)?.plate_id ?? null;
}

/** Why the person's plate is not among the engine's options for the printer. */
function missingReason(
  farm: Farm,
  input: SchedulerInput,
  printerId: string,
  plateId: string,
): string {
  const plate = input.plates.find((p) => p.id === plateId);
  if (plate === undefined) {
    const known = farm.history.plates.find((p) => p.id === plateId);
    return known !== undefined && known.created_at.getTime() > input.now.getTime()
      ? 'plate_not_yet'
      : 'plate_unprintable';
  }
  const printer = input.printers.find((p) => p.id === printerId);
  if (printer === undefined) return 'printer_missing';
  if (printer.profileId !== plate.profileId) return 'profile_mismatch';
  if (input.orders.length === 0) return 'no_orders';
  const parts = Object.keys(plate.yields);
  const ordered = farm.history.batchParts.some((b) => parts.includes(b.part_id));
  if (!ordered) return 'part_in_no_order';
  const wanted = input.orders.some((o) =>
    o.demand.some((d) => d.count > 0 && parts.includes(d.partId)),
  );
  if (!wanted) return 'demand_met';
  const demand = demandOf(input.orders);
  if (!candidatesFor(printer, input, demand).some((c) => c.plate.id === plateId)) {
    return `not_candidate:${waitReasonFor(printer, { ...input, plates: [plate] }, demand)}`;
  }
  return 'taken_by_other_printers';
}

function choiceOf(decision: Decision | undefined): EngineChoice {
  if (decision === undefined) return { kind: 'none' };
  if (decision.kind === 'wait') return { kind: 'wait', reason: decision.reason };
  if (decision.kind === 'measure') return { kind: 'measure', reason: decision.reason };
  const chosen = decision.chosen;
  return {
    kind: 'start',
    plateId: chosen.plateId,
    orderId: chosen.orderId,
    rule: decision.rule,
    heatAt: chosen.heatAt.toISOString(),
    printAt: chosen.printAt.toISOString(),
    endsAt: chosen.endsAt.toISOString(),
    idleS: chosen.idleS,
  };
}

function momentAt(
  farm: Farm,
  run: Run,
  label: Moment['label'],
  at: number,
  formatTime: (at: Date) => string,
): Moment {
  const printerId = run.printer_id as string;
  // The person's printer is ready, with the spool the person started on.
  const input = inputAt(farm, at, new Map([[printerId, run]]));
  const decisions = decide(input);
  const own = decisions.find((d) => d.printerId === printerId);
  const plateId = plateOf(farm, run);
  const options: Option[] =
    own?.kind === 'start' ? [own.chosen, ...own.passedOver.map((p) => p.option)] : [];
  const mine = options.find((o) => o.plateId === plateId);
  const passed =
    own?.kind === 'start' ? own.passedOver.find((p) => p.option.plateId === plateId) : undefined;
  const elsewhere = decisions.find(
    (d) => d.printerId !== printerId && d.kind === 'start' && d.chosen.plateId === plateId,
  );
  return {
    label,
    at: new Date(at).toISOString(),
    choice: choiceOf(own),
    explanation: own === undefined ? [] : explain(own, input, formatTime),
    personsOption:
      mine === undefined
        ? null
        : {
            idleS: mine.idleS,
            costS: mine.costS,
            passed: passed?.reason ?? null,
            savedS: passed?.savedS ?? 0,
          },
    missing:
      plateId === null || mine !== undefined
        ? null
        : missingReason(farm, input, printerId, plateId),
    plateElsewhere:
      elsewhere?.kind === 'start'
        ? { printerId: elsewhere.printerId, printAt: elsewhere.chosen.printAt.toISOString() }
        : null,
  };
}

/** The verdict and its reason for the person's plate against the engine's choice at `moment`. */
export function judge(
  plateId: string | null,
  moment: Moment,
  partsOf: (plateId: string) => string[],
): { verdict: Verdict; reason: string | null } {
  if (plateId === null) return { verdict: 'no_plate', reason: null };
  const choice = moment.choice;
  if (choice.kind === 'start' && choice.plateId === plateId)
    return { verdict: 'agree', reason: null };
  if (moment.missing !== null) return { verdict: 'not_offered', reason: moment.missing };
  if (choice.kind !== 'start') {
    return {
      verdict: 'engine_waits',
      reason: choice.kind === 'none' ? 'not_ready' : choice.reason,
    };
  }
  const same = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().join() === [...b].sort().join();
  if (same(partsOf(choice.plateId), partsOf(plateId)))
    return { verdict: 'same_parts', reason: null };
  const passed = moment.personsOption?.passed ?? null;
  const savedS = moment.personsOption?.savedS ?? 0;
  switch (passed) {
    case 'lower_priority':
      return { verdict: 'other_plate', reason: 'priority' };
    case 'swapped_out':
      return { verdict: 'other_plate', reason: 'idle_swap' };
    case 'same_priority':
      return { verdict: 'other_plate', reason: Math.abs(savedS) < TIE_S ? 'tie_break' : 'idle' };
    case null:
      return { verdict: 'other_plate', reason: 'unknown' };
    default:
      return { verdict: 'other_plate', reason: passed };
  }
}

/**
 * Replays every start of the history. `formatTime` writes times in the engine's explanations.
 * `onStart` hears of each start as it is done, for progress on a long history.
 */
export function replayStarts(
  farm: Farm,
  formatTime: (at: Date) => string,
  onStart?: (done: number, total: number) => void,
): Replay {
  const { history } = farm;
  const partsByPlate = new Map<string, string[]>();
  const partsOf = (plateId: string): string[] => {
    const cached = partsByPlate.get(plateId);
    if (cached !== undefined) return cached;
    const versions = new Set(
      history.versions.filter((v) => v.plate_id === plateId).map((v) => v.id),
    );
    const parts = [
      ...new Set(
        history.versionParts.filter((p) => versions.has(p.version_id)).map((p) => p.part_id),
      ),
    ];
    partsByPlate.set(plateId, parts);
    return parts;
  };
  const runs = history.runs.filter((run) => run.printer_id !== null);
  const starts = runs.map((run, index): StartComparison => {
    onStart?.(index, runs.length);
    const printerId = run.printer_id as string;
    const own = farm.runsByPrinter.get(printerId) ?? [];
    const previous = own[own.indexOf(run) - 1] ?? null;
    const start = run.created_at.getTime();
    const free = previous === null ? null : farm.clearedAt(previous);
    const moments: Moment[] = [];
    if (free !== null && start - free.getTime() >= SAME_MOMENT_MS) {
      moments.push(momentAt(farm, run, 'free', free.getTime(), formatTime));
    }
    const atStart = momentAt(farm, run, 'start', start - 1, formatTime);
    moments.push(atStart);
    const plateId = plateOf(farm, run);
    const { verdict, reason } = judge(plateId, atStart, partsOf);
    const first = moments[0] as Moment;
    const lateS =
      first.choice.kind === 'start'
        ? Math.round((start - new Date(first.choice.heatAt).getTime()) / 1000)
        : null;
    return {
      runId: run.id,
      printerId,
      printerName: history.printers.find((p) => p.id === printerId)?.name ?? run.printer_name,
      source: run.source,
      startedBy: run.started_by,
      outcome: run.outcome,
      plateId,
      plateName: history.plates.find((p) => p.id === plateId)?.name ?? run.path ?? '',
      freeAt: iso(free),
      startAt: run.created_at.toISOString(),
      printedAt: printed(run) ? iso(printStart(run)) : null,
      moments,
      verdict,
      reason,
      lateS,
    };
  });
  return {
    orders: history.orders.map((o) => ({ id: o.id, name: o.name, priority: o.priority })),
    plates: history.plates.map((p) => ({ id: p.id, name: p.name, parts: partsOf(p.id) })),
    printers: history.printers.map((p) => ({ id: p.id, name: p.name })),
    starts,
  };
}
