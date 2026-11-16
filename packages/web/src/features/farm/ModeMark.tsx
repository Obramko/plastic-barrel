import { Automatic, Shadow, Tools } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { useSchedulerMode } from '../scheduler/queries.ts';

/** Who starts the next print on a printer: the farm, a person after the farm's hint, or a person. */
export type MarkKind = 'auto' | 'shadow' | 'manual';

/**
 * The mark of a printer (scheduler switch spec 6.1): none with the scheduler off or unknown and none
 * for a printer out of service; manual for a printer in manual; otherwise the scheduler's position.
 */
export function modeMark(
  scheduler: 'off' | 'shadow' | 'on' | undefined,
  printer: PrinterView['mode'],
): MarkKind | null {
  if (scheduler === undefined || scheduler === 'off' || printer === 'out_of_service') return null;
  if (printer === 'manual') return 'manual';
  return scheduler === 'on' ? 'auto' : 'shadow';
}

const LOOKS = {
  auto: { icon: Automatic, tone: 'text-done' },
  shadow: { icon: Shadow, tone: 'text-muted' },
  manual: { icon: Tools, tone: 'text-check' },
} as const;

export interface ModeMarkProps {
  printer: PrinterView;
  size?: 14 | 16;
  /** Layout only, such as lifting the mark above a row's link. */
  className?: string;
}

/**
 * A small mark at the end of a printer's name line that says who starts its next print, in the
 * colours the owner chose (spec 6.2). It has no room for a word, so its words are its title and its
 * text for screen readers.
 */
export function ModeMark({ printer, size = 16, className = '' }: ModeMarkProps) {
  const { t } = useLingui();
  const scheduler = useSchedulerMode().data?.mode;
  const kind = modeMark(scheduler, printer.mode);
  if (kind === null) return null;
  const words: Record<MarkKind, string> = {
    auto: t`Auto: the farm starts prints here by itself`,
    shadow: t`Shadow: the farm suggests a plate, a person starts it`,
    manual: t`Manual: the scheduler leaves this printer alone`,
  };
  const { icon: Icon, tone } = LOOKS[kind];
  return (
    <span title={words[kind]} className={`inline-flex shrink-0 items-center ${tone} ${className}`}>
      <Icon size={size} aria-hidden="true" />
      <span className="sr-only">{words[kind]}</span>
    </span>
  );
}
