import type { PrinterView } from './api.ts';

/**
 * A printer the farm lost: its state is `offline`, as the farm page shows it, unless the cause is
 * one that is no fault of the printer. A printer still `connecting` has only just been asked for
 * the first time since the server started, and one whose Klipper is `startup` is restarting.
 */
function lost(view: PrinterView): boolean {
  const { connection, klippy } = view.snapshot;
  return view.state === 'offline' && connection !== 'connecting' && klippy !== 'startup';
}

/**
 * How many printers need a look: at least one open warning, a latched needs-check, the state `error`,
 * or a connection that dropped (an unexpected loss is a problem, even though what the farm still
 * shows of the printer is old). A printer counts once however many of these apply. A printer out of
 * service is expected to be broken and to be switched off, so its `error` state and its being offline
 * do not count, as in the tab badge; its warnings and needs-check still do.
 */
export function printersWithProblems(views: readonly PrinterView[]): number {
  return views.filter(
    (view) =>
      view.warnings.length > 0 ||
      view.needsCheck !== null ||
      (view.mode !== 'out_of_service' && (view.state === 'error' || lost(view))),
  ).length;
}
