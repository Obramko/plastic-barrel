import {
  type CarbonIconType,
  CheckmarkOutline,
  ConnectionSignal,
  ConnectionSignalOff,
  MisuseOutline,
  Notification as NotificationIcon,
  WarningAlt,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';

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
    needs_check: { text: t`Needs a check`, icon: WarningAlt, tone: 'text-check' },
    printer_offline: { text: t`Went offline`, icon: ConnectionSignalOff, tone: 'text-off' },
    printer_online: { text: t`Back online`, icon: ConnectionSignal, tone: 'text-done' },
  };
  return (kind) => looks[kind] ?? { text: kind, icon: NotificationIcon, tone: 'text-muted' };
}

/**
 * What happened, in plain words: the kind's text, and for a check also why ("Needs a check after an
 * emergency stop"). A reason from a newer server falls back to the plain kind text.
 */
export function useNotificationText(): (notification: {
  kind: string;
  reason: string | null;
}) => string {
  const { t } = useLingui();
  const look = useKindLook();
  const checks: Record<string, string> = {
    first_connection: t`Needs a check: connected for the first time`,
    klipper_error: t`Needs a check after a Klipper error`,
    emergency_stop: t`Needs a check after an emergency stop`,
    print_failed: t`Needs a check after a failed print`,
    print_cancelled: t`Needs a check after a cancelled print`,
    left_out_of_service: t`Needs a check: back from out of service`,
    unclean_shutdown: t`Needs a check: the server stopped unexpectedly`,
  };
  return ({ kind, reason }) =>
    (kind === 'needs_check' && reason !== null ? checks[reason] : undefined) ?? look(kind).text;
}
