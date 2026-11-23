import type { Presence } from '../presence/model.ts';
import { planVisits, type ReadyEntry, type Span } from '../visit.ts';
import type { EngineValues, SchedulerVisit, WalkKind } from './model.ts';

/** What `visitsFor` plans the visits of one location from (scheduler spec 4.3 to 4.8). */
export interface VisitsInput {
  /** The presence at one location, people and staffed hours alike. */
  presence: Presence[];
  farmValues: EngineValues;
  /** Each person's own visit values, by user id; a value they leave out is the farm's. */
  people: Record<string, Partial<EngineValues>>;
  /** When printers need a person: predicted finishes, cooling included, and paused prints. */
  ready: ReadyEntry[];
  /** The last visit at the location, or null when none is known. */
  lastVisitAt: Date | null;
  now: Date;
  onHold?: boolean;
}

/** Merges overlapping or touching stretches of anyone into the windows when someone is there. */
export function windowsOf(presence: Presence[]): Span[] {
  const merged: Span[] = [];
  const sorted = [...presence].sort((a, b) => a.from.getTime() - b.from.getTime());
  for (const { from, to } of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && from.getTime() <= last.to.getTime()) {
      if (to.getTime() > last.to.getTime()) last.to = to;
    } else merged.push({ from, to });
  }
  return merged;
}

/** Whether a presence stretch holds `at`, both ends included. */
function covers(stretch: Presence, at: number): boolean {
  return stretch.from.getTime() <= at && at <= stretch.to.getTime();
}

/**
 * The visit values in force at `at` (scheduler spec 4.6): those of the person with the smallest
 * minimum interval among the people present, the larger tolerance breaking a tie. A person's own
 * values replace the farm's value by value; the staffed hours (presence of nobody in particular)
 * and nobody present mean the farm's values.
 */
export function valuesInForce(
  input: Pick<VisitsInput, 'presence' | 'farmValues' | 'people'>,
  at: Date,
): EngineValues {
  const time = at.getTime();
  const present = new Set(
    input.presence.filter((stretch) => covers(stretch, time)).map((stretch) => stretch.userId),
  );
  const candidates = [...present].map((userId) =>
    userId === null ? input.farmValues : { ...input.farmValues, ...input.people[userId] },
  );
  const [values] = candidates.sort(
    (a, b) => a.intervalS - b.intervalS || b.toleranceS - a.toleranceS,
  );
  return values ?? input.farmValues;
}

/** Something a person does at a printer during a visit (scheduler spec 4.13, H13). */
export interface WalkAction {
  printerId: string;
  kind: WalkKind;
  /** When the printer needs the person: its print ended and cooled, or it paused. */
  readyAt: Date;
}

/** What the visit does at a paused print: change its spool when it waits for one, else look. */
export function pauseAction(state: { needsSpool?: boolean }): 'spool_change' | 'look' {
  return state.needsSpool === true ? 'spool_change' : 'look';
}

/**
 * The walk of a visit (scheduler spec 4.13, H13): its actions in the order the printers become
 * ready, each done at the visit's time, or when its printer is ready if that is later, plus the
 * longest times of the actions before it and its own. Start planning uses these longest times, so
 * it never promises a start too early.
 */
export function walk(
  visit: Pick<SchedulerVisit, 'at'>,
  actions: WalkAction[],
  values: EngineValues,
): Array<WalkAction & { doneAt: Date }> {
  let cursor = visit.at.getTime();
  return [...actions]
    .sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime())
    .map((action) => {
      // A look at a paused print takes about as long as a clear.
      const durationS = action.kind === 'spool_change' ? values.spoolChangeMaxS : values.clearMaxS;
      cursor = Math.max(cursor, action.readyAt.getTime()) + durationS * 1000;
      return { ...action, doneAt: new Date(cursor) };
    });
}

/**
 * Whether the last visit is still walking along the printers (scheduler spec 18.9): it cleared
 * something less than the longest action of a visit ago, and printers wait for a person now. They
 * are on that walk, so the interval since the last visit holds none of them back.
 */
export function walkUnderWay(input: VisitsInput): boolean {
  const { lastVisitAt, now } = input;
  if (lastVisitAt === null) return false;
  const values = valuesInForce(input, lastVisitAt);
  const longestS = Math.max(values.clearMaxS, values.spoolChangeMaxS);
  return (
    now.getTime() - lastVisitAt.getTime() <= longestS * 1000 &&
    input.ready.some((entry) => entry.readyAt.getTime() <= now.getTime())
  );
}

/**
 * The planned visits of one location (scheduler spec 4.3 to 4.8), or null when it has no presence
 * data (4.1a). The planner of the next visit makes them, inside the windows of `windowsOf` and with
 * the values of the people there, and always with an idle allowance of 0 (4.6). A visit's time is
 * when a person is called, never before now; it lists the people present then, and the staffed
 * hours list nobody (H33). A ready time past the last window has no visit (4.7). While a walk is
 * under way, the printers that wait are its own and the first visit is now (18.9).
 */
export function visitsFor(input: VisitsInput): SchedulerVisit[] | null {
  const [first] = input.presence;
  if (first === undefined) return null;
  const { visits } = planVisits(input.ready, {
    ...input.farmValues,
    idleAllowance: 0,
    lastVisitAt: walkUnderWay(input) ? null : input.lastVisitAt,
    now: input.now,
    onHold: input.onHold === true,
    windows: windowsOf(input.presence),
    valuesAt: (at) => ({ ...valuesInForce(input, at), idleAllowance: 0 }),
  });
  return visits.map((visit) => {
    const at = new Date(Math.max(visit.canGoAt.getTime(), visit.shouldGoAt?.getTime() ?? 0));
    const actions = visit.printers.map(
      ({ id, action, readyAt }): WalkAction => ({
        printerId: id,
        kind: action === 'check' ? 'clear' : action,
        readyAt,
      }),
    );
    return {
      locationId: first.locationId,
      opensAt: visit.opensAt,
      at,
      windowEndsAt: visit.windowEndsAt,
      latestAt: visit.latestAt,
      userIds: [
        ...new Set(
          input.presence.flatMap((stretch) =>
            covers(stretch, at.getTime()) && stretch.userId !== null ? [stretch.userId] : [],
          ),
        ),
      ],
      printers: walk({ at }, actions, valuesInForce(input, at)).map(
        ({ printerId, kind, readyAt, doneAt }) => ({ printerId, action: kind, readyAt, doneAt }),
      ),
    };
  });
}

/**
 * When the visit that takes a printer's clear, its spool change or its look, is done with it and
 * when that visit is called; null when no visit takes it.
 */
export function clearedAt(
  printerId: string,
  visits: SchedulerVisit[] | null,
  action: WalkKind = 'clear',
): { doneAt: Date; visitAt: Date; latestAt: Date } | null {
  for (const visit of visits ?? []) {
    const printer = visit.printers.find(
      (entry) => entry.printerId === printerId && entry.action === action,
    );
    if (printer !== undefined) {
      return { doneAt: printer.doneAt, visitAt: visit.at, latestAt: visit.latestAt };
    }
  }
  return null;
}
