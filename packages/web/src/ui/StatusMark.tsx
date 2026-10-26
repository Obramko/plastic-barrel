import type { CarbonIconType } from '@carbon/icons-react';

export interface StatusMarkProps {
  icon: CarbonIconType;
  label: string;
  /** A state colour class such as `text-busy`; it colours the icon and the label, nothing else. */
  tone: string;
  /** Keeps the label for screen readers only, where the icon must stand alone. */
  labelHidden?: boolean;
  /** Cuts a long label with an ellipsis to keep one line; leave it on in tight spots such as tiles. */
  truncate?: boolean;
  className?: string;
}

/** A state shown as an icon and a word in the state's colour. */
export function StatusMark({
  icon: Icon,
  label,
  tone,
  labelHidden = false,
  truncate = true,
  className = '',
}: StatusMarkProps) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 font-medium ${tone} ${className}`}>
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className={labelHidden ? 'sr-only' : truncate ? 'truncate' : ''}>{label}</span>
    </span>
  );
}
