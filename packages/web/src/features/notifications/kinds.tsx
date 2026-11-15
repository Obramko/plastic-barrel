import {
  type CarbonIconType,
  CheckmarkOutline,
  ConnectionSignal,
  ConnectionSignalOff,
  DocumentAdd,
  DocumentImport,
  MisuseOutline,
  Notification as NotificationIcon,
  PauseOutline,
  PlayOutline,
  Renew,
  WarningAlt,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { Notification } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useHoldEnd } from '../../app/hold.ts';

export interface KindLook {
  /** What happened, as a short sentence after the printer's name. */
  text: string;
  icon: CarbonIconType;
  /** A text colour class. */
  tone: string;
}

/** How each kind of notification reads and looks; a kind from a newer server still shows. */
export function useKindLook(): (kind: string) => KindLook {
  const { t } = useLingui();
  const looks: Record<string, KindLook> = {
    print_finished: {
      text: t`Print finished, clear the plate`,
      icon: CheckmarkOutline,
      tone: 'text-done',
    },
    print_failed: { text: t`Print failed`, icon: MisuseOutline, tone: 'text-err' },
    print_cancelled: { text: t`Print cancelled`, icon: WarningAlt, tone: 'text-check' },
    print_paused: { text: t`Print paused`, icon: PauseOutline, tone: 'text-check' },
    filament_change_needed: {
      text: t`Load the next filament`,
      icon: PauseOutline,
      tone: 'text-check',
    },
    needs_check: { text: t`Needs a check`, icon: WarningAlt, tone: 'text-check' },
    printer_offline: { text: t`Went offline`, icon: ConnectionSignalOff, tone: 'text-off' },
    printer_online: { text: t`Back online`, icon: ConnectionSignal, tone: 'text-done' },
    printer_warning: { text: t`Reports a hardware problem`, icon: WarningAlt, tone: 'text-check' },
    catalog_rate_limited: {
      text: t`GitHub limited the printer database import`,
      icon: WarningAlt,
      tone: 'text-check',
    },
    clearing_hold_set: { text: t`Clearing on hold`, icon: PauseOutline, tone: 'text-check' },
    clearing_hold_changed: {
      text: t`Clearing hold changed`,
      icon: PauseOutline,
      tone: 'text-check',
    },
    clearing_hold_ended: { text: t`Clearing hold ended`, icon: PlayOutline, tone: 'text-done' },
    print_block_set: { text: t`Print block set`, icon: PauseOutline, tone: 'text-check' },
    print_block_changed: { text: t`Print block changed`, icon: PauseOutline, tone: 'text-check' },
    print_block_lifted: { text: t`Print block lifted`, icon: PlayOutline, tone: 'text-done' },
    deadline_at_risk: {
      text: t`An order may miss its deadline`,
      icon: WarningAlt,
      tone: 'text-check',
    },
    upload_waiting: {
      text: t`A file waits to be linked to a plate`,
      icon: DocumentImport,
      tone: 'text-check',
    },
    plate_version_added: {
      text: t`A plate got a new version`,
      icon: DocumentAdd,
      tone: 'text-done',
    },
    print_start_failed: { text: t`A print did not start`, icon: MisuseOutline, tone: 'text-err' },
    distribution_failed: {
      text: t`A version did not reach every printer`,
      icon: MisuseOutline,
      tone: 'text-err',
    },
    run_needs_details: {
      text: t`A print waits for its number of rejected parts`,
      icon: WarningAlt,
      tone: 'text-check',
    },
    repeat_not_started: { text: t`A repeat did not start`, icon: MisuseOutline, tone: 'text-err' },
    spool_replaced_question: {
      text: t`The print went on after a runout. Spool replaced?`,
      icon: Renew,
      tone: 'text-check',
    },
    manual_left: {
      text: t`Still in manual since someone worked on it. Return it to auto?`,
      icon: PauseOutline,
      tone: 'text-check',
    },
  };
  return (kind) => looks[kind] ?? { text: kind, icon: NotificationIcon, tone: 'text-muted' };
}

/**
 * "Closed: plate cleared": why a notification closed, for a notification whose state has ended. A
 * reason from a newer server says only "Closed".
 */
export function useClosedText(): (closedReason: string | null) => string {
  const { t } = useLingui();
  const reasons: Record<string, string> = {
    plate_cleared: t`plate cleared`,
    print_started: t`a new print started`,
    checked: t`checked`,
    online: t`back online`,
    warning_cleared: t`the warning cleared`,
    hold_ended: t`the clearing hold ended`,
    block_ended: t`the print block ended`,
    resumed: t`the print resumed`,
    print_ended: t`the print ended`,
    printer_removed: t`the printer was removed`,
    printer_archived: t`the printer was archived`,
    details_entered: t`the numbers were entered`,
    upload_decided: t`the file was linked or discarded`,
    version_seen: t`someone looked at the version`,
    retried: t`the file was sent again`,
    spool_replaced: t`the spool was replaced`,
    spool_kept: t`the same spool is on`,
    mode_changed: t`the mode changed`,
  };
  return (closedReason) => {
    const reason = closedReason === null ? undefined : reasons[closedReason];
    return reason === undefined ? t`Closed` : t`Closed: ${reason}`;
  };
}

/**
 * "Set by whiskers until 17:00: visitors on site" and the like, for a clearing hold notification;
 * an end on another day than today names the day, as the banner does.
 */
function useHoldText(): (notification: Pick<Notification, 'kind' | 'hold'>) => string | null {
  const { t } = useLingui();
  const end = useHoldEnd();
  const now = useNow();
  return ({ kind, hold }) => {
    if (hold === null) return null;
    const { note } = hold;
    const by = hold.by ?? '';
    const until = hold.endsAt === null ? null : end(hold.endsAt, now);
    if (kind === 'clearing_hold_ended') {
      return hold.by === null
        ? t`Clearing hold over at its end time`
        : t`Clearing hold ended by ${by}`;
    }
    if (kind === 'clearing_hold_changed') {
      return until === null
        ? t`Clearing hold changed by ${by}: ${note}, until someone ends it`
        : t`Clearing hold changed by ${by}: ${note}, until ${until}`;
    }
    return until === null
      ? t`Clearing on hold, set by ${by}: ${note}`
      : t`Clearing on hold until ${until}, set by ${by}: ${note}`;
  };
}

/**
 * "Print block set by whiskers: cleaning day", for a print block notification; one from before the
 * server named the person says the note alone.
 */
function useBlockText(): (
  notification: Pick<Notification, 'kind' | 'hold' | 'reason'>,
) => string | null {
  const { t } = useLingui();
  return ({ kind, hold, reason }) => {
    const by = hold?.by ?? null;
    const note = hold?.note ?? reason;
    if (note === null) return null;
    switch (kind) {
      case 'print_block_set':
        return by === null ? t`Print block set: ${note}` : t`Print block set by ${by}: ${note}`;
      case 'print_block_changed':
        return by === null
          ? t`Print block changed: ${note}`
          : t`Print block changed by ${by}: ${note}`;
      case 'print_block_lifted':
        return by === null
          ? t`Print block lifted: ${note}`
          : t`Print block lifted by ${by}: ${note}`;
      default:
        return null;
    }
  };
}

/**
 * "Bed deviation 0.67 mm, limit 0.5 (controlled measurement)", for a warning that carries the bed
 * numbers; null for every other notification.
 */
function useBedText(): (bed: Notification['bed'] | undefined) => string | null {
  const { t, i18n } = useLingui();
  return (bed) => {
    if (bed == null) return null;
    const deviation = i18n.number(bed.deviationMm, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const limit = i18n.number(bed.limitMm, { maximumFractionDigits: 3 });
    return bed.kind === 'quick'
      ? t`Bed deviation ${deviation} mm, limit ${limit} (quick mesh)`
      : t`Bed deviation ${deviation} mm, limit ${limit} (controlled measurement)`;
  };
}

/**
 * "Wand handles x4.gcode waits to be linked to a plate: a new plate" or "Wand handles x4: version 3
 * from OrcaSlicer, maps copied", for a notification about an uploaded file; null otherwise.
 */
function useUploadText(): (notification: {
  kind: string;
  upload?: Notification['upload'] | undefined;
  reason?: string | null;
}) => string | null {
  const { t } = useLingui();
  const reasons: Record<string, string> = {
    new_plate: t`a new plate`,
    changed_objects: t`the objects changed`,
    changed_slots: t`the filaments changed`,
    unknown_slicer: t`a slicer the manager does not read`,
  };
  return ({ kind, upload, reason }) => {
    if (upload == null) return null;
    if (kind === 'distribution_failed' && upload.versionNumber !== null) {
      const plate = upload.plateName ?? upload.fileName;
      const version = upload.versionNumber;
      const printers = reason ?? '';
      return t`Version ${version} of ${plate} did not reach ${printers}.`;
    }
    if (kind === 'plate_version_added' && upload.versionNumber !== null) {
      const plate = upload.plateName ?? upload.fileName;
      const version = upload.versionNumber;
      const slicer = upload.slicer;
      return slicer === null
        ? t`${plate}: version ${version}, maps copied`
        : t`${plate}: version ${version} from ${slicer}, maps copied`;
    }
    const file = upload.fileName;
    const why = upload.reasons
      .flatMap((reason) => {
        if (reason !== 'profile_mismatch') return reasons[reason] ?? [];
        if (upload.mismatch === null) return [];
        const { slicedFor, sentThrough } = upload.mismatch;
        return [t`sliced for ${slicedFor}, sent through ${sentThrough}`];
      })
      .join(', ');
    return why === ''
      ? t`${file} waits to be linked to a plate`
      : t`${file} waits to be linked to a plate: ${why}`;
  };
}

/**
 * The reasons a repeat of the last print did not start, as a short list ("the spool may run short,
 * a print block is in force"). A code from a newer server is left out; with none known the text is
 * empty.
 */
export function useRepeatReasons(): (codes: readonly string[]) => string {
  const { t } = useLingui();
  const reasons: Record<string, string> = {
    needs_check: t`the printer needs a check`,
    not_cleared: t`the plate is not cleared`,
    print_blocked: t`a print block is in force`,
    power_busy: t`no power is free to heat the bed`,
    other_profile: t`the plate is for another printer profile`,
    bed_too_small: t`the plate does not fit the bed`,
    too_many_tools: t`the plate needs more tools than the printer has`,
    no_file: t`the plate version has no file`,
    not_printable: t`the plate version cannot be printed`,
    waiting_upload: t`the file waits to be linked to a plate`,
    copy_mode: t`the file is sliced for copy or mirror mode`,
    offline: t`the printer is offline`,
    printing: t`the printer is printing`,
    paused: t`the print is paused`,
    heating: t`the printer is heating`,
    out_of_service: t`the printer is out of service`,
    start_in_progress: t`a start is under way`,
    print_writes_off: t`this server may not write to the printer`,
    not_linked: t`the loaded filament is not linked to the plate’s filament`,
    colour_refused: t`the loaded filament does not suit an order`,
    may_run_short: t`the spool may run short`,
    spool_unknown: t`the filament on the printer is not known`,
    several_tools: t`the plate prints with several tools, so the spools are picked in the start dialog`,
    no_version: t`the last print has no plate version to repeat`,
    start_failed: t`the start failed unexpectedly`,
  };
  return (codes) => codes.flatMap((code) => reasons[code] ?? []).join(', ');
}

/**
 * "A repeat did not start: the spool may run short, a print block is in force": the reasons the
 * server sends as codes joined by commas. With none known the plain kind text stands.
 */
function useRepeatText(): (reason: string | null) => string | null {
  const { t } = useLingui();
  const reasons = useRepeatReasons();
  return (reason) => {
    const why = reasons((reason ?? '').split(','));
    return why === '' ? null : t`A repeat did not start: ${why}`;
  };
}

/**
 * What happened, in plain words: the kind's text, for a check also why ("Needs a check after an
 * emergency stop"), for a warning what it is about ("A stepper driver overheated"), and for a
 * clearing hold who, why and until when. A reason from a newer server falls back to the plain kind
 * text.
 */
export function useNotificationText(): (
  notification: Pick<Notification, 'kind' | 'reason'> &
    Partial<Pick<Notification, 'hold' | 'bed' | 'upload'>>,
) => string {
  const { t } = useLingui();
  const look = useKindLook();
  const holdText = useHoldText();
  const blockText = useBlockText();
  const bedText = useBedText();
  const uploadText = useUploadText();
  const repeatText = useRepeatText();
  const checks: Record<string, string> = {
    first_connection: t`Needs a check: connected for the first time`,
    klipper_error: t`Needs a check after a Klipper error`,
    emergency_stop: t`Needs a check after an emergency stop`,
    print_failed: t`Needs a check after a failed print`,
    print_cancelled: t`Needs a check after a cancelled print`,
    left_out_of_service: t`Needs a check: back from out of service`,
    unclean_shutdown: t`Needs a check: the server stopped unexpectedly`,
    restart: t`Needs a check: the server restarted`,
    reconnected: t`Needs a check: back after a lost connection`,
    preheat_timeout: t`Needs a check: the bed did not heat in time`,
    homing_failed: t`Needs a check: homing failed before a print`,
  };
  const warnings: Record<string, string> = {
    host_under_voltage: t`Low voltage on the host board`,
    host_under_voltage_since_boot: t`The host board had low voltage since it started`,
    host_throttled: t`The host board is throttling`,
    host_overheating: t`The host board is overheating`,
    mcu_overheating: t`The MCU board is overheating`,
    driver_overheating: t`A stepper driver is overheating`,
    driver_overheated: t`A stepper driver overheated`,
    driver_short_circuit: t`A stepper driver reports a short circuit`,
    software_warning: t`The printer software warns about something`,
    light_stuck_on: t`Could not switch the light off`,
    spoolman_mismatch: t`The printer uses another Spoolman than the farm`,
    left_on: t`No print, but a heater or the motors are on`,
  };
  const pauses: Record<string, string> = {
    runout: t`Print paused: out of filament`,
    jam: t`Print paused: filament stuck`,
  };
  const limits: Record<string, string> = {
    anonymous: t`GitHub limited the printer database import. A GitHub token in Farm settings raises the limit.`,
    token: t`GitHub limited the printer database import, even with the farm’s GitHub token. Try again later.`,
  };
  return ({ kind, reason, hold, bed, upload }) =>
    uploadText({ kind, upload, reason }) ??
    blockText({ kind, hold: hold ?? null, reason }) ??
    (kind === 'printer_warning' ? bedText(bed) : undefined) ??
    (kind === 'repeat_not_started' ? repeatText(reason ?? null) : undefined) ??
    (reason === null
      ? undefined
      : kind === 'needs_check'
        ? checks[reason]
        : kind === 'printer_warning'
          ? warnings[reason]
          : kind === 'catalog_rate_limited'
            ? limits[reason]
            : kind === 'print_paused'
              ? pauses[reason]
              : kind === 'filament_change_needed'
                ? t`Load ${reason}`
                : undefined) ??
    holdText({ kind, hold: hold ?? null }) ??
    look(kind).text;
}

/** Who a notification is about: the printer, or the farm part it concerns when it names none. */
export function useSubject(): (notification: { kind: string; printerName: string }) => string {
  const { t } = useLingui();
  return ({ kind, printerName }) =>
    printerName !== ''
      ? printerName
      : kind === 'catalog_rate_limited'
        ? t`Printer database`
        : kind === 'upload_waiting' ||
            kind === 'plate_version_added' ||
            kind === 'distribution_failed'
          ? t`Files`
          : t`Farm`;
}
