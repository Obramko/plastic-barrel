import type { FarmHooks, PrinterView } from '@plastic-barrel/core';
import type { DebugLog } from './log-book.ts';

const TAP = 'debug-log';

/** The fields of a printer the `printer-state` category follows; a change of one is written. */
interface FollowedState {
  connection: string;
  klippy: string | null;
  job: string;
  file: string | null;
  state: string;
  needsCheck: string | null;
  mode: string;
}

function followed(view: PrinterView): FollowedState {
  return {
    connection: view.snapshot.connection,
    klippy: view.snapshot.klippy,
    job: view.snapshot.job.state,
    file: view.snapshot.job.filename,
    state: view.state,
    needsCheck: view.needsCheck?.reason ?? null,
    mode: view.mode,
  };
}

/** The fields that differ, before and after; null when nothing did. */
function changes(
  before: FollowedState,
  after: FollowedState,
): { before: Partial<FollowedState>; after: Partial<FollowedState> } | null {
  const was: Record<string, unknown> = {};
  const now: Record<string, unknown> = {};
  for (const key of Object.keys(after) as (keyof FollowedState)[]) {
    if (before[key] === after[key]) continue;
    was[key] = before[key];
    now[key] = after[key];
  }
  return Object.keys(now).length === 0
    ? null
    : { before: was as Partial<FollowedState>, after: now as Partial<FollowedState> };
}

/**
 * Writes the debug entries that hooks already carry (F74): printer state changes, notifications,
 * uploads waiting and lights.
 */
export function tapDebugLog(deps: { hooks: FarmHooks; debug: DebugLog }): void {
  const { hooks, debug } = deps;
  const states = new Map<string, FollowedState>();
  hooks.printerUpdated.tapPromise(TAP, async (view) => {
    const now = followed(view);
    const was = states.get(view.id);
    states.set(view.id, now);
    if (!debug.on('printer-state')) return;
    if (was === undefined) {
      debug.write('printer-state', 'Printer changed', {
        printerId: view.id,
        before: null,
        after: now,
      });
      return;
    }
    const diff = changes(was, now);
    if (diff !== null)
      debug.write('printer-state', 'Printer changed', { printerId: view.id, ...diff });
  });
  hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
    states.delete(id);
    debug.write('printer-state', 'Printer removed', { printerId: id });
  });
  hooks.notification.tapPromise(TAP, async (notification) => {
    debug.write('notifications', 'Notification raised', {
      notificationId: notification.id,
      kind: notification.kind,
      printerId: notification.printerId,
      reason: notification.reason,
    });
  });
  hooks.notificationClosed.tapPromise(TAP, async (notification) => {
    debug.write('notifications', 'Notification closed', {
      notificationId: notification.id,
      kind: notification.kind,
      printerId: notification.printerId,
      closedReason: notification.closedReason,
    });
  });
  hooks.uploadChanged.tapPromise(TAP, async ({ waiting }) => {
    debug.write('uploads', 'Uploads waiting', { waiting });
  });
  hooks.lightChanged.tapPromise(TAP, async ({ lightId, printerIds }) => {
    debug.write('lights', 'Light changed', { lightId, printerIds });
  });
}
