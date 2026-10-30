import { createContext, type ReactNode, useContext } from 'react';
import { Label } from 'react-aria-components';

export interface FieldLabelProps {
  children: string;
  /**
   * Adds a red asterisk after the label. It is only drawn and sits outside the label element: the
   * field itself tells assistive technology that it is required.
   */
  isRequired?: boolean | undefined;
  /** Beside the label and outside it, such as the levels a setting can be set at. */
  aside?: ReactNode;
  /** `small` sets a quiet label at the caption size, below the heading size a lone label otherwise gets. */
  labelSize?: FieldLabelSize;
}

export type FieldLabelSize = 'default' | 'small';

/** True inside a `FieldGroup`: its legend names the setting, so the fields' own labels step down. */
export const InGroupContext = createContext(false);

const SIZE = { alone: 'text-heading', inGroup: 'text-label', small: 'text-meta' } as const;

/** The label above or beside a form field, the same in every form; smaller inside a group. */
export function FieldLabel({
  children,
  isRequired = false,
  aside,
  labelSize = 'default',
}: FieldLabelProps) {
  const inGroup = useContext(InGroupContext);
  const size = labelSize === 'small' ? SIZE.small : inGroup ? SIZE.inGroup : SIZE.alone;
  // A small label keeps the quieter look labels had before settings got their bigger ones.
  const labelClass =
    labelSize === 'small' ? `font-medium ${size} text-muted` : `font-semibold ${size} text-text`;
  const label = !isRequired ? (
    <Label className={labelClass}>{children}</Label>
  ) : (
    <span className="inline-flex items-baseline gap-0.5">
      <Label className={labelClass}>{children}</Label>
      <span aria-hidden="true" className={`font-semibold ${size} text-err`}>
        *
      </span>
    </span>
  );
  if (aside === undefined) return label;
  // Wrapped under a long label, the aside keeps the 6 px its tap area needs above it (SettingLevels).
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1.5">
      {label}
      {aside}
    </span>
  );
}
