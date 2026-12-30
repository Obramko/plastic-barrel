import {
  Automatic,
  type CarbonIconType,
  CheckmarkOutline,
  ConnectionSignal,
  ConnectionSignalOff,
  Construction,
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
import { daysLeft, parseKeyDetail, parseSpoolChangeDetail } from '@plastic-barrel/core';
import type { Notification } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useHoldEnd } from '../../app/hold.ts';
import { can, useMe } from '../../app/session.ts';
import { useRepairNoticeText } from '../printing/repairReasons.tsx';
import { useRepeatReasons } from './repeatReasons.ts';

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
    printers_unreachable: {
      text: t`The server lost the link to every printer`,
      icon: ConnectionSignalOff,
      tone: 'text-off',
    },
    printers_reachable: {
      text: t`The link to the printers is back`,
      icon: ConnectionSignal,
      tone: 'text-done',
    },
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
    upload_waiting: {
      text: t`A file waits to be linked to a plate`,
      icon: DocumentImport,
      tone: 'text-check',
    },
    one_off_waiting: {
      text: t`A one-off file waits to be printed`,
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
    repeats_go_on: {
      text: t`The file goes on repeating the plate. Cancel the print when you have enough.`,
      icon: Renew,
      tone: 'text-check',
    },
    spool_replaced_question: {
      text: t`The print went on after a runout. Spool replaced?`,
      icon: Renew,
      tone: 'text-check',
    },
    spool_replaced_refused: {
      text: t`“Spool replaced” was not recorded`,
      icon: MisuseOutline,
      tone: 'text-check',
    },
    spool_change_now: { text: t`Change the spool now`, icon: Renew, tone: 'text-check' },
    manual_left: {
      text: t`Still in manual since someone worked on it. Return it to auto?`,
      icon: PauseOutline,
      tone: 'text-check',
    },
    scheduler_mode_changed: {
      text: t`The scheduler was switched`,
      icon: Automatic,
      tone: 'text-muted',
    },
    visit_declined: {
      text: t`Nobody is going to the visit`,
      icon: MisuseOutline,
      tone: 'text-check',
    },
    sent_to_repair: {
      text: t`Sent to repair`,
      icon: Construction,
      tone: 'text-err',
    },
    ai_key_expiring: { text: t`The AI key expires soon`, icon: WarningAlt, tone: 'text-check' },
    ai_key_rejected: {
      text: t`The provider rejected the AI key`,
      icon: MisuseOutline,
      tone: 'text-err',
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
    spool_replaced_resumed: t`the spool was replaced and the print resumed`,
    print_ended: t`the print ended`,
    print_paused: t`the print paused`,
    printer_removed: t`the printer was removed`,
    printer_archived: t`the printer was archived`,
    details_entered: t`the numbers were entered`,
    upload_decided: t`the file was linked or discarded`,
    version_seen: t`someone looked at the version`,
    retried: t`the file was sent again`,
    spool_replaced: t`the spool was replaced`,
    spool_kept: t`the same spool is on`,
    mode_changed: t`the mode changed`,
    mode_switched: t`the scheduler was switched again`,
    out_of_service: t`the printer is out of service`,
    reminded_again: t`a new reminder replaced it`,
    key_replaced: t`the key was replaced`,
    key_works: t`the key works again`,
    key_rejected: t`the key stopped working`,
    connection_removed: t`the connection was removed`,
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
 * "tiger switched the scheduler to Shadow: …", for a switch of the scheduler (scheduler switch spec
 * 7.3). The Ukrainian names the person in brackets, so it needs no grammatical gender.
 */
function useModeText(): (
  notification: Pick<Notification, 'kind' | 'hold' | 'reason'>,
) => string | null {
  const { t } = useLingui();
  return ({ kind, hold, reason }) => {
    if (kind !== 'scheduler_mode_changed') return null;
    const by = hold?.by ?? '';
    switch (reason) {
      case 'shadow':
        return t`${by} switched the scheduler to Shadow: the farm suggests plates and starts none.`;
      case 'on':
        return t`${by} turned auto starts on: printers in auto take plates from their queues by themselves.`;
      case 'off':
        return t`${by} turned auto starts off.`;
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
 * "Wand handles x4.gcode waits to be linked to a plate: a new plate", "Keychain cat.gcode waits to
 * be printed once" or "Wand handles x4: version 3 from OrcaSlicer, maps copied", for a notification
 * about an uploaded file; null otherwise.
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
    if (kind === 'one_off_waiting') return t`${file} waits to be printed once`;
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
    Partial<Pick<Notification, 'hold' | 'bed' | 'upload' | 'detail'>>,
) => string {
  const { t } = useLingui();
  const look = useKindLook();
  const holdText = useHoldText();
  const blockText = useBlockText();
  const bedText = useBedText();
  const uploadText = useUploadText();
  const repeatText = useRepeatText();
  const modeText = useModeText();
  const repairText = useRepairNoticeText();
  const aiKeyText = useAiKeyText();
  const spoolChangeText = useSpoolChangeText();
  const me = useMe().data;
  const mayChangeSettings = me != null && can(me, 'settings.manage');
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
    bed_measurement_failed: t`Needs a check: the bed measurement failed`,
    restored: t`Needs a check: the farm was restored from an archive`,
  };
  // What the printer told of a change while the server was off (spec 4.1.4).
  const restartChanges: Record<string, string> = {
    job: t`Needs a check: a print ran while the server was off`,
    config: t`Needs a check: the printer's config changed while the server was off`,
    klipper: t`Needs a check: Klipper restarted while the server was off`,
    unknown: t`Needs a check: the server restarted and the printer could not say what happened meanwhile`,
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
    paused_hot_nozzle: t`Paused for a long time, the nozzle is still hot`,
    nozzle_reset_while_printing: t`The print went on while the farm cooled the nozzle back; the farm heated it again`,
  };
  const spoolRefusals: Record<string, string> = {
    no_filament_known: t`“Spool replaced” was not recorded: the farm does not know which filament was on the printer`,
    no_unused_spool: t`“Spool replaced” was not recorded: Spoolman has no new spool of this filament`,
    spoolman_unreachable: t`“Spool replaced” was not recorded: Spoolman did not answer`,
  };
  const pauses: Record<string, string> = {
    runout: t`Print paused: out of filament`,
    jam: t`Print paused: filament stuck`,
  };
  const limits: Record<string, string> = {
    anonymous: mayChangeSettings
      ? t`GitHub limited the printer database import. A GitHub token in Farm settings raises the limit.`
      : t`GitHub limited the printer database import. A GitHub token raises the limit; someone who manages the farm settings can add one.`,
    token: t`GitHub limited the printer database import, even with the farm’s GitHub token. Try again later.`,
  };
  // A location whose printers all dropped together, and their return, with the printers' names.
  const outageText = (kind: string, names: string) =>
    kind === 'printers_unreachable'
      ? t`The server lost the link to every printer: ${names}. Most likely the network or VPN, not the printers.`
      : kind === 'printers_reachable'
        ? t`The link to the printers is back: ${names}`
        : undefined;
  return ({ kind, reason, hold, bed, upload, detail }) =>
    aiKeyText({ kind, detail }) ??
    (kind === 'spool_change_now' ? spoolChangeText(detail) : null) ??
    (kind === 'sent_to_repair'
      ? repairText({ reason, note: detail ?? null, by: hold?.by ?? null })
      : undefined) ??
    (detail ? outageText(kind, detail) : undefined) ??
    modeText({ kind, hold: hold ?? null, reason }) ??
    uploadText({ kind, upload, reason }) ??
    blockText({ kind, hold: hold ?? null, reason }) ??
    (kind === 'printer_warning' ? bedText(bed) : undefined) ??
    (kind === 'repeat_not_started' ? repeatText(reason ?? null) : undefined) ??
    (reason === null
      ? undefined
      : kind === 'needs_check'
        ? ((reason === 'restart' && detail ? restartChanges[detail] : undefined) ?? checks[reason])
        : kind === 'printer_warning'
          ? warnings[reason]
          : kind === 'catalog_rate_limited'
            ? limits[reason]
            : kind === 'print_paused'
              ? pauses[reason]
              : kind === 'filament_change_needed'
                ? t`Load ${reason}`
                : kind === 'spool_replaced_refused'
                  ? spoolRefusals[reason]
                  : undefined) ??
    holdText({ kind, hold: hold ?? null }) ??
    look(kind).text;
}

/**
 * "Change the spool now. It runs out around 00:40, and the printer waits until 08:00.", from the
 * times its detail carries; null without them.
 */
function useSpoolChangeText(): (detail: string | null | undefined) => string | null {
  const { t } = useLingui();
  const end = useHoldEnd();
  return (detail) => {
    const times = parseSpoolChangeDetail(detail);
    if (times === null) return null;
    const { until } = times;
    // A night's wait needs no day; a longer one names it.
    const near = (time: Date) => time.getTime() - times.at.getTime() < 24 * 3_600_000;
    const at = end(times.at.toISOString(), times.at);
    if (until === null) {
      return t`Change the spool now. It runs out around ${at}, and the printer waits for a person.`;
    }
    const waits = end(until.toISOString(), near(until) ? until : times.at);
    return t`Change the spool now. It runs out around ${at}, and the printer waits until ${waits}.`;
  };
}

/**
 * "The key expires on Mar 21, 2027. Colour suggestions use it.": an AI key notice, from the date
 * and uses its detail carries (AI key expiry spec); null for every other notification.
 */
function useAiKeyText(): (notification: {
  kind: string;
  detail?: string | null | undefined;
}) => string | null {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow();
  const useLabels: Record<string, string> = {
    colour_suggestions: t`Colour suggestions`,
    part_suggestions: t`Part suggestions`,
    farm_questions: t`Farm questions`,
    docs_questions: t`Documentation questions`,
    commands: t`Commands in the bot`,
  };
  return ({ kind, detail }) => {
    if (kind !== 'ai_key_expiring' && kind !== 'ai_key_rejected') return null;
    const parsed = parseKeyDetail(detail);
    if (parsed === null) return null;
    const uses = parsed.uses
      .map((use) => useLabels[use])
      .filter((label) => label !== undefined)
      .join(', ');
    if (kind === 'ai_key_rejected') {
      const since = dates.calendarDay(parsed.date, { day: 'numeric', month: 'short' });
      const said = t`The key does not work since ${since}.`;
      return uses === '' ? said : `${said} ${t`${uses} do not work.`}`;
    }
    const date = dates.calendarDay(parsed.date, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    const said =
      daysLeft(parsed.date, dates.day(now)) < 0
        ? t`The key expired on ${date}.`
        : t`The key expires on ${date}.`;
    return uses === '' ? said : `${said} ${t`${uses} use it.`}`;
  };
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
            kind === 'one_off_waiting' ||
            kind === 'plate_version_added' ||
            kind === 'distribution_failed'
          ? t`Files`
          : t`Farm`;
}
