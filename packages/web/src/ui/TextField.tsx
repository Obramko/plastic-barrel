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
  /** The label size: `small` sets it at the caption size instead of the heading size a lone label gets. */
  labelSize?: FieldLabelSize;
}

export function TextField({
  label,
  description,
  placeholder,
  isRequired,
  labelSize,
  errorMessage,
  ...props
}: TextFieldProps) {
  const refused = errorMessage !== undefined && errorMessage !== null;
  return (
    <AriaTextField
      {...props}
      {...(isRequired === undefined ? {} : { isRequired })}
      {...(errorMessage === undefined ? {} : { validationBehavior: 'aria' as const })}
      {...(refused ? { isInvalid: true } : {})}
      className="flex flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired} {...(labelSize === undefined ? {} : { labelSize })}>
        {label}
      </FieldLabel>
      <Input
        {...(placeholder === undefined ? {} : { placeholder })}
        className="field min-h-11 px-3 text-label text-text desk:text-body outline-brass-hi placeholder:text-faint data-[invalid]:border-err data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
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
