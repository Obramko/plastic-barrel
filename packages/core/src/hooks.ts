import { AsyncParallelHook, AsyncSeriesBailHook } from 'tapable';
import type { Capability } from './adapter.ts';
import type { BedMeasurementKind } from './bed-level.ts';
import type { Camera } from './camera.ts';
import type { OpenWarning } from './health.ts';
import type { ClearingHold } from './hold.ts';
import type { OnMyWay } from './on-my-way.ts';
import type { NeedsCheckReason, PrinterMode, PrinterSnapshot, TechnicalState } from './printer.ts';

/** The cell a printer stands in (spec 3.1a); `row` and `column` count from 0. */
export interface PrinterPlace {
  id: string;
  /** The place's name, so a client can show it without another request. */
  name: string;
  row: number;
  column: number;
}

/**
 * What a printer looks like (spec 3.2c): a picture served by the manager under its id, either the
 * printer's own photo or, when `inherited`, its model's picture.
 */
export interface PrinterPhoto {
  id: string;
  inherited: boolean;
}

/** The newest bed measurement of one kind, as a printer's view shows it. */
export interface BedSummary {
  /** When the measurement started. */
  at: Date;
  /** The highest probed point minus the lowest, in millimetres. */
  deviationMm: number;
  /** The limit it was judged against when it was taken, in millimetres. */
  limitMm: number;
}

/** Whether a printer can take part in the bed level check (bed level spec 10.1). */
export type BedLevelAvailability = 'available' | 'no_bed_mesh' | 'no_probe' | 'unknown';

/** What the bed level check says about one printer. */
export interface BedLevelView {
  /** Whether the check is on for this printer. */
  enabled: boolean;
  /** `unknown` until the printer's capabilities are known. */
  availability: BedLevelAvailability;
  /** The limit for a controlled measurement that applies to the printer, in millimetres. */
  limitMm: number;
  /** The limit for a quick mesh from a print that applies to the printer, in millimetres. */
  quickLimitMm: number;
  /** The newest finished measurement of each kind; null for none yet. */
  latest: { quick: BedSummary | null; controlled: BedSummary | null };
}

/** Everything a client needs to show one printer. Contains no secrets. */
export interface PrinterView {
  id: string;
  name: string;
  tags: string[];
  place: PrinterPlace | null;
  /** The printer's profile (spec 3.2b), or null for none. */
  profileId: string | null;
  photo: PrinterPhoto | null;
  /**
   * Temperature series, by their id in the temperature history, that the printer page leaves off
   * its chart. Shared by everyone who looks at the printer.
   */
  hiddenTemperatureSeries: string[];
  /**
   * Cameras, by name, that the printer page leaves out, for everyone. A camera the printer adds
   * later is shown until someone hides it.
   */
  hiddenCameras: string[];
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  state: TechnicalState;
  snapshot: PrinterSnapshot;
  capabilities: Capability[];
  /** The printer's cameras as it lists them, disabled ones included (spec 4.9). */
  cameras: Camera[];
  remainingS: number | null;
  /**
   * When the current print should end by the server's clock, or null without an estimate. Unlike
   * `remainingS` it stays right while a client shows an old view, such as during a dropped stream.
   */
  endsAt: Date | null;
  /**
   * When the printer began to wait for a person (a check, a plate to clear or a pause), or null when
   * it does not wait. Kept in memory only: after a restart it counts from when the manager started.
   */
  waitingSince: Date | null;
  /**
   * When the plate of a finished print is cool enough to clear (spec 4.1.8): the end of the print
   * plus the printer's cooling time (`coolingS`). The printer cools while this is in the future; its state stays
   * `awaiting_clear`. Null without a cooling time, when no plate waits, while a check is latched (a
   * person should look now) and when the end of the print is unknown. Like `endsAt` it is a time by
   * the server's clock, so it stays right in an old view.
   */
  coolingUntil: Date | null;
  /**
   * How long a plate of this printer cools after a print ends, in seconds; 0 for none. The printer's
   * own `coolingMin`, else its model's, else the farm's (spec 4.1.8).
   */
  coolingS: number;
  /** Trouble the printer reports about itself that has not cleared yet, oldest first (spec 4.12). */
  warnings: OpenWarning[];
  /** The bed level check for this printer (bed level spec 3 and 10.1). */
  bedLevel: BedLevelView;
}

export type NotificationKind =
  | 'print_finished'
  | 'print_failed'
  | 'print_cancelled'
  | 'needs_check'
  | 'printer_offline'
  | 'printer_online'
  | 'printer_warning'
  /** A printer database stopped answering an import because of its rate limit (spec 4.12.5). */
  | 'catalog_rate_limited'
  | 'clearing_hold_set'
  | 'clearing_hold_changed'
  | 'clearing_hold_ended';

/** What a notification about the clearing hold says (spec 4.2.15). */
export interface HoldNotice {
  /** Who set, changed or ended the hold; null when it ran out at its end time. */
  by: string | null;
  note: string;
  endsAt: Date | null;
}

/** What a notification about a bed that is out of level says. */
export interface BedNotice {
  /** Which kind of measurement found it; the two are judged against different limits. */
  kind: BedMeasurementKind;
  /** How far the bed deviates, in millimetres. */
  deviationMm: number;
  /** The limit it was judged against, in millimetres. */
  limitMm: number;
}

export interface FarmNotification {
  id: string;
  kind: NotificationKind;
  /**
   * The printer it is about; null for one about the farm, such as `catalog_rate_limited` or a
   * clearing hold.
   */
  printerId: string | null;
  /** Empty for a notification about the farm. */
  printerName: string;
  /**
   * Why: for `needs_check` the reason for the check, for `printer_warning` the condition; for
   * `catalog_rate_limited`, `token` when the refused requests carried a token and `anonymous` when
   * not; null for every other kind.
   */
  reason: string | null;
  /** The hold, for the `clearing_hold_*` kinds; null for every other kind. */
  hold: HoldNotice | null;
  /** The bed numbers, for a `printer_warning` about a bed out of level; null for every other kind. */
  bed: BedNotice | null;
  createdAt: Date;
}

/** A printer that left the farm: it was deleted, so clients drop it. */
export interface RemovedPrinter {
  id: string;
}

export interface GuardContext {
  printer: PrinterView;
}

export type GuardVerdict = { allow: false; reason: string };

/** Extension points of the core (spec 5.1.4). Events are parallel; guards run in order and the first veto wins. */
export interface FarmHooks {
  printerUpdated: AsyncParallelHook<[PrinterView]>;
  /** A printer the farm ran is gone from storage; no `printerUpdated` follows for it. */
  printerRemoved: AsyncParallelHook<[RemovedPrinter]>;
  notification: AsyncParallelHook<[FarmNotification]>;
  /** The clearing hold was set, changed or ended; carries the hold now in force, or null. */
  holdChanged: AsyncParallelHook<[ClearingHold | null]>;
  /** Someone said they are on their way, or stopped being on it; carries who is now, or null. */
  onMyWayChanged: AsyncParallelHook<[OnMyWay | null]>;
  beforeStart: AsyncSeriesBailHook<[GuardContext], GuardVerdict | undefined>;
}

export function createFarmHooks(): FarmHooks {
  return {
    printerUpdated: new AsyncParallelHook(['printer']),
    printerRemoved: new AsyncParallelHook(['printer']),
    notification: new AsyncParallelHook(['notification']),
    holdChanged: new AsyncParallelHook(['hold']),
    onMyWayChanged: new AsyncParallelHook(['onMyWay']),
    beforeStart: new AsyncSeriesBailHook(['context']),
  };
}

interface TapLike {
  name: string;
  type: 'sync' | 'async' | 'promise';
  fn: (...args: unknown[]) => unknown;
}

function invokeTap(tap: TapLike, args: unknown[]): Promise<unknown> {
  if (tap.type === 'promise') {
    return Promise.resolve().then(() => tap.fn(...args));
  }
  if (tap.type === 'async') {
    return new Promise((resolve, reject) => {
      tap.fn(...args, (error: unknown, result: unknown) =>
        error ? reject(error) : resolve(result),
      );
    });
  }
  return Promise.resolve().then(() => tap.fn(...args));
}

function tapsOf(hook: { taps: unknown }): TapLike[] {
  return hook.taps as TapLike[];
}

/** How long an event listener may take before the caller stops waiting for it. */
export const DEFAULT_LISTENER_TIMEOUT_MS = 5000;

/**
 * Calls every tap of an event hook on its own, so a broken or hung extension cannot stop the others or
 * the caller (spec 5.1.5). Errors and timeouts go to `onError` with the tap's name. A listener that
 * times out keeps running in the background; only the wait for it ends.
 */
export async function callSafely<T>(
  hook: AsyncParallelHook<[T]>,
  value: T,
  onError: (error: unknown, tapName: string) => void,
  timeoutMs: number = DEFAULT_LISTENER_TIMEOUT_MS,
): Promise<void> {
  await Promise.all(
    tapsOf(hook).map(async (tap) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Hook listener timed out after ${timeoutMs} ms`)),
          timeoutMs,
        );
      });
      try {
        await Promise.race([invokeTap(tap, [value]), timeout]);
      } catch (error: unknown) {
        onError(error, tap.name);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

/**
 * Runs guards one by one with a timeout each. A guard that times out or throws blocks or allows the
 * action according to `onTimeout`, so a dead extension can neither silently disable a safety check
 * nor stop the farm (spec 5.1.5).
 */
export async function runGuards(
  hook: AsyncSeriesBailHook<[GuardContext], GuardVerdict | undefined>,
  context: GuardContext,
  options: { timeoutMs: number; onTimeout: 'block' | 'allow' },
): Promise<{ allowed: boolean; reason: string | null }> {
  for (const tap of tapsOf(hook)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), options.timeoutMs);
    });
    let outcome: unknown;
    try {
      outcome = await Promise.race([invokeTap(tap, [context]), timeout]);
    } catch {
      outcome = 'error';
    } finally {
      clearTimeout(timer);
    }
    if (outcome === 'timeout' || outcome === 'error') {
      if (options.onTimeout === 'block')
        return { allowed: false, reason: `${outcome}:${tap.name}` };
      continue;
    }
    const verdict = outcome as GuardVerdict | undefined;
    if (verdict !== undefined && verdict.allow === false) {
      return { allowed: false, reason: verdict.reason };
    }
  }
  return { allowed: true, reason: null };
}
