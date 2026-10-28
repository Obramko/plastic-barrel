import { Label } from 'react-aria-components';

export interface FieldLabelProps {
  children: string;
  /**
   * Adds a red asterisk after the label. It is only drawn and sits outside the label element: the
   * field itself tells assistive technology that it is required.
   */
  isRequired?: boolean | undefined;
}

const LABEL = 'font-medium text-meta text-muted';

/** The label above or beside a form field, the same in every form. */
export function FieldLabel({ children, isRequired = false }: FieldLabelProps) {
  if (!isRequired) return <Label className={LABEL}>{children}</Label>;
  return (
    <span className="inline-flex items-baseline gap-0.5">
      <Label className={LABEL}>{children}</Label>
      <span aria-hidden="true" className="font-medium text-meta text-err">
        *
      </span>
    </span>
  );
}
