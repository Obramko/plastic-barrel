import { type CarbonIconType, ErrorOutline, Information, WarningAlt } from '@carbon/icons-react';
import type { ReactNode } from 'react';

const TONES: Record<AlertTone, { icon: CarbonIconType; colour: string }> = {
  info: { icon: Information, colour: 'text-muted' },
  warning: { icon: WarningAlt, colour: 'text-check' },
  error: { icon: ErrorOutline, colour: 'text-err' },
};

export type AlertTone = 'info' | 'warning' | 'error';

export interface AlertProps {
  tone: AlertTone;
  children: ReactNode;
  className?: string;
}

/**
 * A message about the page itself: information, a warning or an error. Warnings and errors are
 * announced at once. Only the icon carries the colour; the text keeps full contrast.
 */
export function Alert({ tone, children, className = '' }: AlertProps) {
  const { icon: Icon, colour } = TONES[tone];
  return (
    <div
      role={tone === 'info' ? 'status' : 'alert'}
      data-tone={tone}
      className={`flex items-start gap-2 rounded-control border border-rule px-3 py-2.5 text-text ${className}`}
    >
      <Icon size={16} aria-hidden="true" className={`mt-0.5 shrink-0 ${colour}`} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
