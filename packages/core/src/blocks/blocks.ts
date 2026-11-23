import { expandWeekly } from '../local-time.ts';
import type { BlockedStretch, BlockScope, PrintBlock, PrintBlockPolicy } from './model.ts';

/** Where a printer stands: the levels a print block can cover it at (scheduler spec 5.1). */
export interface PrinterChain {
  printerId: string;
  placeId: string | null;
  locationId: string;
}

const MINUTE_MS = 60_000;

/** Whether a block set at `scope` covers the printer. */
function covers(scope: BlockScope, chain: PrinterChain): boolean {
  switch (scope.kind) {
    case 'farm':
      return true;
    case 'location':
      return chain.locationId === scope.id;
    case 'place':
      return chain.placeId === scope.id;
    case 'printer':
      return chain.printerId === scope.id;
  }
}

/** Every block on the printer's chain that has not been lifted: farm, location, place, printer. */
export function blocksOn(chain: PrinterChain, blocks: PrintBlock[]): PrintBlock[] {
  return blocks.filter((block) => block.liftedAt === null && covers(block.scope, chain));
}

/** Per field, the stricter of two policies (scheduler spec 5.6). */
function stricter(a: PrintBlockPolicy, b: PrintBlockPolicy): PrintBlockPolicy {
  return {
    overrunMin: Math.min(a.overrunMin, b.overrunMin),
    preheatBeforeEndMin: Math.min(a.preheatBeforeEndMin, b.preheatBeforeEndMin),
    autoStartAfter: a.autoStartAfter && b.autoStartAfter,
    measurementsAllowed: a.measurementsAllowed && b.measurementsAllowed,
  };
}

/** A window's end in epoch milliseconds; a window without an end lasts forever. */
function endMs(to: Date | null): number {
  return to === null ? Number.POSITIVE_INFINITY : to.getTime();
}

/**
 * The windows of one block that reach into `from`..`to`. A weekly block follows the zone it was set
 * in: the farm's for a farm-wide block, the location's otherwise (H15). A one-off block that began
 * before `from` is cut at `from`.
 */
function windowsOf(
  block: PrintBlock,
  zones: { location: string; farm: string },
  from: Date,
  to: Date,
): Array<{ from: number; to: number }> {
  const { timing } = block;
  if (timing.kind === 'weekly') {
    const zone = block.scope.kind === 'farm' ? zones.farm : zones.location;
    return expandWeekly(timing.stretches, zone, from, to).map((window) => ({
      from: window.from.getTime(),
      to: window.to.getTime(),
    }));
  }
  const start = timing.from?.getTime() ?? Number.NEGATIVE_INFINITY;
  const end = endMs(timing.until);
  return end > from.getTime() && start < to.getTime()
    ? [{ from: Math.max(start, from.getTime()), to: end }]
    : [];
}

/**
 * The printer's blocked stretches that reach into `from`..`to`, sorted (scheduler spec 5.6). The
 * windows of every block on its chain that overlap or touch merge into one stretch with the
 * strictest policy of its windows, field by field. A stretch whose `to` is null lasts until someone
 * lifts a block.
 */
export function blockedStretches(
  chain: PrinterChain,
  blocks: PrintBlock[],
  zones: { location: string; farm: string },
  from: Date,
  to: Date,
): BlockedStretch[] {
  const windows = blocksOn(chain, blocks)
    .flatMap((block) => windowsOf(block, zones, from, to).map((window) => ({ ...window, block })))
    .sort((a, b) => a.from - b.from);
  const merged: Array<{
    from: number;
    to: number;
    blockIds: string[];
    notes: string[];
    policy: PrintBlockPolicy;
  }> = [];
  for (const window of windows) {
    const last = merged.at(-1);
    if (last !== undefined && window.from <= last.to) {
      last.to = Math.max(last.to, window.to);
      if (!last.blockIds.includes(window.block.id)) {
        last.blockIds.push(window.block.id);
        last.notes.push(window.block.note);
      }
      last.policy = stricter(last.policy, window.block.policy);
    } else {
      merged.push({
        from: window.from,
        to: window.to,
        blockIds: [window.block.id],
        notes: [window.block.note],
        policy: { ...window.block.policy },
      });
    }
  }
  return merged.map((stretch) => ({
    ...stretch,
    from: new Date(stretch.from),
    to: Number.isFinite(stretch.to) ? new Date(stretch.to) : null,
  }));
}

/** The stretch that holds `at`, if any. */
export function stretchAt(stretches: BlockedStretch[], at: Date): BlockedStretch | null {
  const time = at.getTime();
  return (
    stretches.find((stretch) => stretch.from.getTime() <= time && time < endMs(stretch.to)) ?? null
  );
}

/** The first stretch that begins at or after `at`, if any. */
export function nextStretch(stretches: BlockedStretch[], at: Date): BlockedStretch | null {
  return stretches.find((stretch) => stretch.from.getTime() >= at.getTime()) ?? null;
}

/**
 * The first moment at or after `at` outside every stretch, or null when a stretch without an end
 * holds it.
 */
export function firstFree(stretches: BlockedStretch[], at: Date): Date | null {
  let time = at.getTime();
  for (const stretch of stretches) {
    if (stretch.from.getTime() <= time && time < endMs(stretch.to)) {
      if (stretch.to === null) return null;
      time = stretch.to.getTime();
    }
  }
  return new Date(time);
}

/** How much of `from`..`to` falls into the stretches, in milliseconds. */
export function blockedMs(stretches: BlockedStretch[], from: Date, to: Date): number {
  return stretches.reduce(
    (sum, stretch) =>
      sum +
      Math.max(
        0,
        Math.min(to.getTime(), endMs(stretch.to)) -
          Math.max(from.getTime(), stretch.from.getTime()),
      ),
    0,
  );
}

/** Whether an automatic bed measurement may run at `at` (bed level 6.7, scheduler spec 5.3). */
export function blockAllowsMeasurement(stretches: BlockedStretch[], at: Date): boolean {
  return stretchAt(stretches, at)?.policy.measurementsAllowed ?? true;
}

/**
 * When pre-heat may begin inside a stretch: its last minutes, or never without an end, a lead or a
 * start by itself after it (a start that waits for a confirmation heats after the end, spec 5.4).
 */
function preheatOpening(stretch: BlockedStretch): number | null {
  const { policy } = stretch;
  if (stretch.to === null || policy.preheatBeforeEndMin <= 0 || !policy.autoStartAfter) return null;
  return stretch.to.getTime() - stretch.policy.preheatBeforeEndMin * MINUTE_MS;
}

/** Whether a bed may heat at `at`: outside every stretch, or in the last minutes its policy allows. */
export function preheatAllowedAt(stretches: BlockedStretch[], at: Date): boolean {
  const stretch = stretchAt(stretches, at);
  if (stretch === null) return true;
  const opening = preheatOpening(stretch);
  return opening !== null && at.getTime() >= opening;
}

/**
 * Every instant in `from`..`to` at which what a printer may do changes: a stretch begins or ends,
 * or pre-heat opens before the end of a stretch that starts prints by itself. The loop sets its
 * timers from these (C2).
 */
export function boundaries(stretches: BlockedStretch[], from: Date, to: Date): Date[] {
  const times = new Set<number>();
  for (const stretch of stretches) {
    times.add(stretch.from.getTime());
    if (stretch.to !== null) times.add(stretch.to.getTime());
    const opening = preheatOpening(stretch);
    if (opening !== null) times.add(opening);
  }
  return [...times]
    .filter((time) => time >= from.getTime() && time <= to.getTime())
    .sort((a, b) => a - b)
    .map((time) => new Date(time));
}
