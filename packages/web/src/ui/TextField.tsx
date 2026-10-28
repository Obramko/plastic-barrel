import {
  TextField as AriaTextField,
  type TextFieldProps as AriaTextFieldProps,
  FieldError,
  Input,
  Text,
} from 'react-aria-components';
import { FieldLabel } from './FieldLabel.tsx';

export interface TextFieldProps extends Omit<AriaTextFieldProps, 'className' | 'children'> {
  label: string;
  /** A hint under the field, such as the format it expects. */
  description?: string;
  placeholder?: string;
}

export function TextField({
  label,
  description,
  placeholder,
  isRequired,
  ...props
}: TextFieldProps) {
  return (
    <AriaTextField
      {...props}
      {...(isRequired === undefined ? {} : { isRequired })}
      className="flex flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <Input
        {...(placeholder === undefined ? {} : { placeholder })}
        className="field min-h-11 px-3 text-label text-text desk:text-body outline-brass-hi placeholder:text-faint data-[invalid]:border-err data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
      />
      {description !== undefined && (
        <Text slot="description" className="text-meta text-muted">
          {description}
        </Text>
      )}
      <FieldError className="text-meta text-err" />
    </AriaTextField>
  );
}
