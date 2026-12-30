import type { FarmNotification, NotificationKind } from './hooks.ts';

/** Why a notification closed by itself (notification cleanup spec 1.3 and 4). */
export const CLOSE_REASONS = [
  'plate_cleared',
  'print_started',
  'checked',
  'online',
  'warning_cleared',
  'hold_ended',
  'block_ended',
  'resumed',
  /** The paused print runs again on a spool that was replaced during the pause or right after it. */
  'spool_replaced_resumed',
  'print_ended',
  /** The print stopped, which a notice of its own tells. */
  'print_paused',
  'printer_removed',
  'printer_archived',
  'details_entered',
  'upload_decided',
  'version_seen',
  'retried',
  'spool_replaced',
  'spool_kept',
  'mode_changed',
  /** A newer switch of the scheduler's mode replaced this one (scheduler switch spec 7.5). */
  'mode_switched',
  /** The printer went out of service, which ends what was told about it (`settlePrinter`). */
  'out_of_service',
  /** A week before an AI key's date a new reminder replaced the month one (AI key expiry spec). */
  'reminded_again',
  /** The AI connection got a new key or a new date. */
  'key_replaced',
  /** A check of the AI connection got an answer. */
  'key_works',
  /** The provider rejected the key, which a notice of its own now tells. */
  'key_rejected',
  /** The AI connection, or its key, was removed. */
  'connection_removed',
] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

const PRINT_KINDS: ReadonlySet<NotificationKind> = new Set([
  'print_finished',
  'print_failed',
  'print_cancelled',
]);
const HOLD_KINDS: ReadonlySet<NotificationKind> = new Set([
  'clearing_hold_set',
  'clearing_hold_changed',
]);
const BLOCK_KINDS: ReadonlySet<NotificationKind> = new Set([
  'print_block_set',
  'print_block_changed',
]);

/**
 * The kinds that describe a state and close when it ends. The others tell of something that
 * happened, such as a print block that was lifted, so they never close. A print block that was set
 * or changed closes once that block is lifted or runs out (`block_ended`). A run that
 * needs details closes when the code that raised it says so (`details_entered`); printer state
 * never closes it, only the printer going away does. A waiting upload closes the same way once
 * the upload is confirmed or discarded (`upload_decided`), a one-off file left to the farm once it
 * is linked or discarded (`upload_decided`) or starts printing (`print_started`), a version made by
 * itself once someone who confirms files has looked at its plate (`version_seen`), and a
 * distribution that failed once no printer of it is left failed after it was tried again
 * (`retried`). "Spool replaced?" closes on a spool change (`spool_replaced`) or on "No"
 * (`spool_kept`), never by printer state; a "spool replaced" the farm refused closes once the printer
 * holds another spool (`spool_replaced`) or is refused for another reason (`reminded_again`). An AI key notice closes when the server's watch of the
 * keys says so. "Change the spool now" closes once the spool is replaced or the print stops.
 */
export const CLOSING_KINDS: readonly NotificationKind[] = [
  ...PRINT_KINDS,
  'print_paused',
  'filament_change_needed',
  'needs_check',
  'printer_offline',
  'printers_unreachable',
  'printer_warning',
  ...HOLD_KINDS,
  ...BLOCK_KINDS,
  'run_needs_details',
  'print_start_failed',
  'repeat_not_started',
  'repeats_go_on',
  'upload_waiting',
  'one_off_waiting',
  'plate_version_added',
  'distribution_failed',
  'spool_replaced_question',
  'spool_replaced_refused',
  'spool_change_now',
  'manual_left',
  'scheduler_mode_changed',
  'sent_to_repair',
  'ai_key_expiring',
  'ai_key_rejected',
];

/** What the farm knows about one printer now, as far as its notifications care. */
export interface PrinterState {
  online: boolean;
  /** A print is running or paused on the plate. */
  printing: boolean;
  /** The stored job state is `paused`, so it stays true while a paused printer is offline. */
  paused: boolean;
  plateCleared: boolean;
  needsCheck: boolean;
  outOfService: boolean;
  /** The conditions of the printer's open warnings. */
  warningConditions: readonly string[];
  /** The printer is in manual because a person acted on it from the farm (printer control 3.2). */
  manualByControl: boolean;
  /** When a spool was last recorded as replaced on it since the farm started; null for never. */
  spoolReplacedAt: Date | null;
}

export interface Closing {
  id: string;
  reason: CloseReason;
}

/**
 * The open notifications of one printer whose state has ended, with the reason. `printer` is null
 * for a printer that is gone (`printer_removed`). A printer out of service closes everything about
 * it (`out_of_service`) but the left-on
 * warning, which closes like any other warning (spec 4.13.6), the notification that runs wait for
 * numbers, which stays until they are entered, and the one that tells it went to repair, which closes
 * when it leaves out of service (`mode_changed`). A print notification closes when a print runs on the plate or a newer print notification exists (a print
 * that ran while the manager was off), else when the plate is cleared. A warning closes when no
 * open warning of its condition is left; one that names no condition, when none is left at all.
 */
export function settlePrinter(
  open: readonly FarmNotification[],
  printer: PrinterState | null,
): Closing[] {
  const closings: Closing[] = [];
  const newestPrint = open
    .filter((notification) => PRINT_KINDS.has(notification.kind))
    .reduce<FarmNotification | null>(
      (newest, notification) =>
        newest === null || newer(notification, newest) ? notification : newest,
      null,
    );
  for (const notification of open) {
    const reason =
      printer === null
        ? 'printer_removed'
        : printer.outOfService &&
            !isLeftOnWarning(notification) &&
            !staysWithRuns(notification) &&
            notification.kind !== 'sent_to_repair'
          ? 'out_of_service'
          : ended(notification, printer, notification !== newestPrint);
    if (reason !== null) closings.push({ id: notification.id, reason });
  }
  return closings;
}

/**
 * The open notifications of a printer that is being archived: all of them close, since an archived
 * printer is no longer in the farm's care (printer archive spec, section on notification cleanup).
 */
export function archivePrinter(open: readonly FarmNotification[]): Closing[] {
  return open.map((notification) => ({ id: notification.id, reason: 'printer_archived' }));
}

/**
 * The open notifications about the farm whose state has ended: the hold ones once no hold is in
 * force, and every switch of the scheduler's mode but the newest (scheduler switch spec 7.5).
 */
export function settleFarm(open: readonly FarmNotification[], holdInForce: boolean): Closing[] {
  const holds: Closing[] = holdInForce
    ? []
    : open
        .filter((notification) => HOLD_KINDS.has(notification.kind))
        .map((notification) => ({ id: notification.id, reason: 'hold_ended' }));
  const switches = open.filter((notification) => notification.kind === 'scheduler_mode_changed');
  const newest = switches.reduce<FarmNotification | null>(
    (latest, notification) =>
      latest === null || newer(notification, latest) ? notification : latest,
    null,
  );
  return [
    ...holds,
    ...switches
      .filter((notification) => notification !== newest)
      .map((notification): Closing => ({ id: notification.id, reason: 'mode_switched' })),
  ];
}

/** A print block not lifted and not over, as the closing of its notifications needs it. */
export interface OpenBlock {
  id: string;
  note: string;
  /** When a one-off block runs out by itself; null for a weekly block or one only a person lifts. */
  until: Date | null;
}

/**
 * The open `print_block_set` and `print_block_changed` notifications whose block has ended: lifted,
 * or past its `until`. One stored without a block id closes when no open block has its note. With
 * `blocks` null (not known yet) nothing closes.
 */
export function settleBlocks(
  open: readonly FarmNotification[],
  blocks: readonly OpenBlock[] | null,
  now: Date,
): Closing[] {
  if (blocks === null) return [];
  const inForce = blocks.filter((block) => block.until === null || block.until > now);
  const ids = new Set(inForce.map((block) => block.id));
  const notes = new Set(inForce.map((block) => block.note));
  return open
    .filter((notification) => BLOCK_KINDS.has(notification.kind))
    .filter((notification) =>
      notification.blockId === null
        ? !notes.has(notification.reason ?? '')
        : !ids.has(notification.blockId),
    )
    .map((notification) => ({ id: notification.id, reason: 'block_ended' }));
}

function ended(
  notification: FarmNotification,
  printer: PrinterState,
  superseded: boolean,
): CloseReason | null {
  switch (notification.kind) {
    case 'print_finished':
    case 'print_failed':
    case 'print_cancelled':
      if (printer.printing || superseded) return 'print_started';
      return printer.plateCleared ? 'plate_cleared' : null;
    case 'print_start_failed':
    case 'repeat_not_started':
      return printer.printing ? 'print_started' : null;
    case 'print_paused':
    case 'filament_change_needed':
      if (printer.paused) return null;
      if (!printer.printing) return 'print_ended';
      return printer.spoolReplacedAt !== null && printer.spoolReplacedAt >= notification.createdAt
        ? 'spool_replaced_resumed'
        : 'resumed';
    case 'spool_change_now':
      if (printer.spoolReplacedAt !== null && printer.spoolReplacedAt >= notification.createdAt) {
        return 'spool_replaced';
      }
      if (!printer.printing) return 'print_ended';
      return printer.paused ? 'print_paused' : null;
    case 'repeats_go_on':
      return printer.printing ? null : 'print_ended';
    case 'needs_check':
      return printer.needsCheck ? null : 'checked';
    case 'manual_left':
      if (printer.printing) return 'print_started';
      return printer.manualByControl ? null : 'mode_changed';
    case 'sent_to_repair':
      return printer.outOfService ? null : 'mode_changed';
    case 'printer_offline':
      return printer.online ? 'online' : null;
    case 'printer_warning': {
      const left =
        notification.reason === null
          ? printer.warningConditions.length > 0
          : printer.warningConditions.includes(notification.reason);
      return left ? null : 'warning_cleared';
    }
    default:
      return null;
  }
}

/** The runs that wait for numbers wait on, whatever the printer does; only its removal closes this. */
function staysWithRuns(notification: FarmNotification): boolean {
  return notification.kind === 'run_needs_details';
}

function isLeftOnWarning(notification: FarmNotification): boolean {
  return notification.kind === 'printer_warning' && notification.reason === 'left_on';
}

function newer(a: FarmNotification, b: FarmNotification): boolean {
  const at = a.createdAt.getTime() - b.createdAt.getTime();
  return at !== 0 ? at > 0 : a.id > b.id;
}
