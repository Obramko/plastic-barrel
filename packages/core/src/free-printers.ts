import type { FarmAction } from './farm-action.ts';
import type { PrinterView } from './hooks.ts';

/** What the rule reads of a printer. */
export type FreePrinterView = Pick<PrinterView, 'id' | 'name' | 'state' | 'mode' | 'needsCheck'> & {
  location: Pick<PrinterView['location'], 'id'>;
};

/**
 * Where a printer of a group stands since its plate was cleared: `free` waits for a print and has
 * waited the notice time; `pending` waits but not that long yet; `started` printed since; `other`
 * no longer waits for a print for another reason (out of service, a check, a print block, offline,
 * or a start on its way).
 */
export type FreePrinterState = 'free' | 'pending' | 'started' | 'other';

/** Printers cleared within one visit, and where each stands now. */
export interface FreePrinterGroup {
  /** Stable while the group lasts: the id of its first clear. */
  key: string;
  locationId: string;
  /** When its first plate was cleared. */
  clearedAt: Date;
  /** Who cleared its plates, in order, each once; a clear from the printer names nobody. */
  clearedBy: string[];
  printers: Array<{ id: string; name: string; clearedAt: Date; state: FreePrinterState }>;
  /** No printer of it waits for a print any more, nor will once its notice time is up. */
  done: boolean;
}

const WAITING_FOR_PRINT = new Set(['idle']);
const PRINTED = new Set(['heating', 'printing', 'paused', 'awaiting_clear']);

/**
 * The printers that were cleared and wait for a print (notifications plan R18, design 8), grouped
 * by visit: clears at one location less than `toleranceS` apart share a group. A printer is free
 * `noticeS` after its plate was cleared while no print has begun on it, it is in service, has no
 * latched check, no print block in force (`blocked`) and no start on its way (`aboutToStart`). A
 * later clear of the same printer means it printed in between. `noticeS` 0 lists nothing.
 */
export function freePrinters(
  views: readonly FreePrinterView[],
  actions: readonly FarmAction[],
  now: Date,
  options: {
    noticeS: number;
    toleranceS: number;
    blocked: ReadonlySet<string>;
    aboutToStart: ReadonlySet<string>;
  },
): FreePrinterGroup[] {
  if (options.noticeS <= 0) return [];
  const clears = actions
    .filter((action) => action.kind === 'plate_cleared' && action.printerId !== null)
    .toSorted((a, b) => a.at.getTime() - b.at.getTime());
  const byId = new Map(views.map((view) => [view.id, view]));
  const stateOf = (action: FarmAction): FreePrinterState => {
    const id = action.printerId as string;
    const later = clears.some(
      (other) => other.printerId === id && other.at.getTime() > action.at.getTime(),
    );
    const view = byId.get(id);
    if (later || (view !== undefined && PRINTED.has(view.state))) return 'started';
    if (
      view === undefined ||
      !WAITING_FOR_PRINT.has(view.state) ||
      view.mode === 'out_of_service' ||
      view.needsCheck !== null ||
      options.blocked.has(id) ||
      options.aboutToStart.has(id)
    ) {
      return 'other';
    }
    return now.getTime() - action.at.getTime() >= options.noticeS * 1000 ? 'free' : 'pending';
  };

  const groups: FarmAction[][] = [];
  const open = new Map<string, FarmAction[]>();
  for (const clear of clears) {
    const current = open.get(clear.locationId);
    const last = current?.at(-1);
    if (
      current !== undefined &&
      last !== undefined &&
      clear.at.getTime() - last.at.getTime() < options.toleranceS * 1000
    ) {
      current.push(clear);
      continue;
    }
    const started = [clear];
    groups.push(started);
    open.set(clear.locationId, started);
  }

  return groups.map((group) => {
    // A printer cleared twice within one visit counts by its later clear.
    const latest = new Map<string, FarmAction>();
    for (const clear of group) latest.set(clear.printerId as string, clear);
    const printers = [...latest.values()].map((clear) => ({
      id: clear.printerId as string,
      name: byId.get(clear.printerId as string)?.name ?? clear.printerName,
      clearedAt: clear.at,
      state: stateOf(clear),
    }));
    const first = group[0] as FarmAction;
    return {
      key: first.id,
      locationId: first.locationId,
      clearedAt: first.at,
      clearedBy: [...new Set(group.flatMap((clear) => clear.userId ?? []))],
      printers,
      done: printers.every((printer) => printer.state === 'started' || printer.state === 'other'),
    };
  });
}
