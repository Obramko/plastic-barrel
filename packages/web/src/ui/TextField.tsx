import type { ReactNode } from 'react';
import {
  TextField as AriaTextField,
  type TextFieldProps as AriaTextFieldProps,
  FieldError,
  Input,
  Text,
} from 'react-aria-components';
import { FieldLabel, type FieldLabelSize } from './FieldLabel.tsx';

export interface TextFieldProps extends Omit<AriaTextFieldProps, 'className' | 'children'> {
  label: string;
  /** A hint under the field, such as the format it expects. */
  description?: string;
  placeholder?: string;
  /** Why the value is refused, shown under the field and read with it; the field is marked invalid. */
  errorMessage?: string | null | undefined;
  /**
   * A key or token the person pastes in: masked where the browser can, and a plain text field
   * otherwise, because a password field makes the browser offer to save it as a login and fill in
   * a username nearby.
   */
  secret?: boolean;
  /** Text a machine reads, such as G-code: set in the mono font, left alone by spelling checks. */
  technical?: boolean;
  /** The label size: `small` sets it at the caption size instead of the heading size a lone label gets. */
  labelSize?: FieldLabelSize;
  /** Keeps the label for assistive technology only, where a row or a column header already names the field. */
  labelHidden?: boolean;
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
}

export function TextField({
  label,
  description,
  placeholder,
  isRequired,
  labelSize,
  labelHidden = false,
  labelAside,
  errorMessage,
  secret = false,
  technical = false,
  ...props
}: TextFieldProps) {
  const refused = errorMessage !== undefined && errorMessage !== null;
  return (
    <AriaTextField
      {...props}
      {...(secret ? { type: 'text' as const, autoComplete: 'off' } : {})}
      {...(technical ? { autoComplete: 'off', autoCorrect: 'off', spellCheck: 'false' } : {})}
      {...(isRequired === undefined ? {} : { isRequired })}
      {...(errorMessage === undefined ? {} : { validationBehavior: 'aria' as const })}
      {...(refused ? { isInvalid: true } : {})}
      className="flex flex-col gap-1.5"
    >
      {labelHidden ? (
        <span className="sr-only">
          <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
        </span>
      ) : (
        <FieldLabel
          isRequired={isRequired}
          aside={labelAside}
          {...(labelSize === undefined ? {} : { labelSize })}
        >
          {label}
        </FieldLabel>
      )}
      <Input
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(secret ? { spellCheck: false, 'data-1p-ignore': '', 'data-lpignore': 'true' } : {})}
        className={`field min-h-11 px-3 text-label text-text desk:text-body outline-brass-hi placeholder:text-faint data-[disabled]:cursor-not-allowed data-[disabled]:opacity-60 data-[invalid]:border-err data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2${secret ? ' [-webkit-text-security:disc]' : ''}${technical ? ' mono' : ''}`}
      />
      {description !== undefined && (
        <Text slot="description" className="text-meta text-muted">
          {description}
        </Text>
      )}
      <FieldError className="text-meta text-err">{refused ? errorMessage : undefined}</FieldError>
    </AriaTextField>
  );
}
