import type { NotificationKind } from './hooks.ts';
import { QUIET_DANGER_CONDITIONS } from './quiet-hours.ts';

/**
 * Where a notification is told (notifications design section 4): at once as something that stands
 * still (`now`), as part of the next visit (`visit`), to the person who starts prints
 * (`dispatcher`), or in the app only (`log`).
 */
export type Shelf = 'now' | 'visit' | 'dispatcher' | 'log';

export const SHELVES: readonly Shelf[] = ['now', 'visit', 'dispatcher', 'log'];

/** How channels deliver a notification (notifications design section 9, plan R5). */
export interface Route {
  shelf: Shelf;
  /** Whether a channel sends it with a sound. */
  ring: boolean;
  /** Whether the people on site at the printer's location get it. */
  onSite: boolean;
  /** Whether the dispatchers get it: the people with `prints.dispatch` (plan R7). */
  dispatchers: boolean;
  /** Whether the person who acted gets it: who started, sent, or cleared. */
  actor: boolean;
  /**
   * Whether it goes out when nobody is on site. When false it is held at night and reaches only the
   * people who asked to be woken by a failure (plan R6).
   */
  atNight: boolean;
  /** How long a channel waits before sending it, in seconds; one that closes first is never sent. */
  afterS: number;
  /**
   * Whether whoever raised it chose its people, as for a clearing hold or a print block: the route
   * then leaves its audience as raised and sends it at once.
   */
  ownAudience: boolean;
  /**
   * Whether the delivery each chat and person chose for the shelf still applies although its raiser
   * chose the people; missing for one that goes as raised.
   */
  byShelf?: boolean;
}

/** Notifications of the same kind and reason that arrive this close together share one Now message. */
export const NOW_JOIN_S = 60;
/**
 * A warning a group chat heard of, which cleared and came back this soon, is not news again: it
 * joins the message that told it (load test of 30.11, fix 8).
 */
export const GROUP_RETURN_HOLD_S = 600;
/** A Now notification still open this long after it was raised, with someone on site, is sent again. */
export const NOW_REPEAT_S = 900;
/** How long a slow warning must last before the dispatcher hears of it. */
const SLOW_WARNING_S = 300;

/**
 * Checks nobody needs to hear of (notifications design 7.3, plan R13): a restart of the manager, and
 * checks a person caused themselves, such as those of a restore.
 */
export const LOG_CHECK_REASONS: readonly string[] = [
  'restart',
  'unclean_shutdown',
  'left_out_of_service',
  'first_connection',
  'restored',
];

/**
 * Warnings of danger to the hardware, which reach the dispatcher at any hour: the heat or the power
 * can be switched off from the app.
 */
export const HARDWARE_CONDITIONS: readonly string[] = QUIET_DANGER_CONDITIONS;

/** Warnings that the dispatcher hears of once they last, without a sound. */
const SLOW_CONDITIONS: readonly string[] = ['bed_out_of_level', 'light_stuck_on'];
/** Warnings that stay in the app. */
const LOG_CONDITIONS: readonly string[] = ['spoolman_mismatch', 'software_warning'];

/** Kinds whose raiser picks the people, sent at once as they are today. */
const OWN_AUDIENCE: readonly NotificationKind[] = [
  'clearing_hold_set',
  'clearing_hold_changed',
  'clearing_hold_ended',
  'print_block_set',
  'print_block_changed',
  'print_block_lifted',
  'scheduler_mode_changed',
  'manual_left',
];

/** Kinds nobody at the farm has to act on now: the app shows them, channels do not. */
const LOG_KINDS: readonly NotificationKind[] = [
  'upload_waiting',
  'plate_version_added',
  'distribution_failed',
  'catalog_rate_limited',
  // Admin notices for the people who manage farm settings (AI key expiry spec).
  'ai_key_expiring',
  'ai_key_rejected',
];

const NOW: Route = {
  shelf: 'now',
  ring: true,
  onSite: true,
  dispatchers: true,
  actor: false,
  atNight: false,
  afterS: 0,
  ownAudience: false,
};
const LOG: Route = {
  shelf: 'log',
  ring: false,
  onSite: false,
  dispatchers: false,
  actor: false,
  atNight: false,
  afterS: 0,
  ownAudience: false,
};
const DISPATCHER: Route = {
  shelf: 'dispatcher',
  ring: false,
  onSite: false,
  dispatchers: true,
  actor: false,
  atNight: true,
  afterS: 0,
  ownAudience: false,
};

/**
 * The route of a notification (notifications design section 9, plan R5, R13 and R29). `printing`
 * says whether a print was running on the printer when it was raised, which decides where a printer
 * going offline belongs.
 */
export function routeOf(
  kind: NotificationKind | string,
  reason: string | null,
  context: { printing: boolean },
): Route {
  // The people who manage printers hear of a repair without a sound (clear-to-repair spec 7).
  if (kind === 'sent_to_repair') {
    return {
      ...NOW,
      ring: false,
      onSite: false,
      dispatchers: false,
      atNight: true,
      ownAudience: true,
    };
  }
  // The people on site who asked for it, once: a repeat would not change what they decided.
  if (kind === 'spool_change_now') {
    return { ...NOW, onSite: false, dispatchers: false, ownAudience: true, byShelf: true };
  }
  if ((OWN_AUDIENCE as readonly string[]).includes(kind)) {
    return { ...NOW, onSite: false, dispatchers: false, atNight: true, ownAudience: true };
  }
  if ((LOG_KINDS as readonly string[]).includes(kind)) return LOG;
  switch (kind) {
    case 'print_finished':
      return { ...NOW, shelf: 'visit', dispatchers: false };
    case 'print_failed':
    case 'print_cancelled':
    case 'print_paused':
    case 'filament_change_needed':
    case 'repeats_go_on':
      return NOW;
    case 'needs_check':
      return reason !== null && LOG_CHECK_REASONS.includes(reason) ? LOG : NOW;
    case 'printer_offline':
    case 'printers_unreachable':
      return context.printing ? NOW : DISPATCHER;
    // The farm sends these to the people its offline notice reached (notifications design 4).
    case 'printer_online':
    case 'printers_reachable':
      return DISPATCHER;
    case 'printer_warning':
      return warningRoute(reason);
    case 'spool_replaced_question':
    case 'spool_replaced_refused':
      return { ...NOW, dispatchers: false };
    case 'visit_declined':
      return DISPATCHER;
    case 'run_needs_details':
      return { ...DISPATCHER, dispatchers: false, actor: true };
    case 'print_start_failed':
    case 'repeat_not_started':
    case 'one_off_waiting':
      return { ...DISPATCHER, ring: true, actor: true };
    default:
      return NOW;
  }
}

function warningRoute(condition: string | null): Route {
  if (condition === null) return NOW;
  if (HARDWARE_CONDITIONS.includes(condition)) return { ...NOW, atNight: true };
  if (SLOW_CONDITIONS.includes(condition)) return { ...DISPATCHER, afterS: SLOW_WARNING_S };
  if (LOG_CONDITIONS.includes(condition)) return LOG;
  return NOW;
}

/**
 * Whether a notification is only for the people who may control printers online (main design
 * {12.4bg}): a paused print, a filament change, and heat or motors left on, by an idle printer or a
 * long pause. They act on it from the app with the heaters, the fans and the motors; an operator who
 * only clears plates and starts prints does not need it. Group chats still get it.
 */
export function forControllers(kind: NotificationKind | string, reason: string | null): boolean {
  if (kind === 'print_paused' || kind === 'filament_change_needed') return true;
  return kind === 'printer_warning' && (reason === 'left_on' || reason === 'paused_hot_nozzle');
}

/**
 * Whether group chats may get a notification of a shelf: every shelf but the log. Each group's own
 * routing then decides (release spec 5.4); by default a group gets only what stands still, as the
 * visit message tells it about visits (plan R8).
 */
export function groupChatsGet(shelf: Shelf): boolean {
  return shelf !== 'log';
}

/**
 * Whether two Now notifications tell of the same trouble, so one sound is enough for both
 * (notifications design 7.2): the same kind and reason, or a failure and the check it latched on the
 * same printer.
 */
export function sameCause(a: Told, b: Told): boolean {
  if (a.kind === b.kind && (a.reason ?? null) === (b.reason ?? null)) return true;
  const stops = new Set(['print_failed', 'print_cancelled', 'needs_check']);
  return (
    a.printerId !== null &&
    a.printerId === b.printerId &&
    a.kind !== b.kind &&
    stops.has(a.kind) &&
    stops.has(b.kind)
  );
}

interface Told {
  kind: string;
  reason?: string | null;
  printerId: string | null;
}
