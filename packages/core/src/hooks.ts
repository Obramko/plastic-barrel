import { AsyncParallelHook, AsyncSeriesBailHook } from 'tapable';
import type { Capability } from './adapter.ts';
import type { NeedsCheckReason, PrinterMode, PrinterSnapshot, TechnicalState } from './printer.ts';

/** Everything a client needs to show one printer. Contains no secrets. */
export interface PrinterView {
  id: string;
  name: string;
  tags: string[];
  grid: { x: number; y: number } | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  state: TechnicalState;
  snapshot: PrinterSnapshot;
  capabilities: Capability[];
  remainingS: number | null;
}

export type NotificationKind =
  | 'print_finished'
  | 'print_failed'
  | 'print_cancelled'
  | 'needs_check'
  | 'printer_offline'
  | 'printer_online';

export interface FarmNotification {
  id: string;
  kind: NotificationKind;
  printerId: string;
  printerName: string;
  createdAt: Date;
}

export interface GuardContext {
  printer: PrinterView;
}

export type GuardVerdict = { allow: false; reason: string };

/** Extension points of the core (spec 5.1.4). Events are parallel; guards run in order and the first veto wins. */
export interface FarmHooks {
  printerUpdated: AsyncParallelHook<[PrinterView]>;
  notification: AsyncParallelHook<[FarmNotification]>;
  beforeStart: AsyncSeriesBailHook<[GuardContext], GuardVerdict | undefined>;
}

export function createFarmHooks(): FarmHooks {
  return {
    printerUpdated: new AsyncParallelHook(['printer']),
    notification: new AsyncParallelHook(['notification']),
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
