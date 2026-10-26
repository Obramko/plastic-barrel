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
