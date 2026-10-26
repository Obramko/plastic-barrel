import {
  TextField as AriaTextField,
  type TextFieldProps as AriaTextFieldProps,
  FieldError,
  Input,
  Label,
  Text,
} from 'react-aria-components';

export interface TextFieldProps extends Omit<AriaTextFieldProps, 'className' | 'children'> {
  label: string;
  /** A hint under the field, such as the format it expects. */
  description?: string;
  placeholder?: string;
}

export function TextField({ label, description, placeholder, ...props }: TextFieldProps) {
  return (
    <AriaTextField {...props} className="flex flex-col gap-1.5">
      <Label className="font-medium text-cap text-muted">{label}</Label>
      <Input
        {...(placeholder === undefined ? {} : { placeholder })}
        className="well min-h-11 border-0 px-3 text-[16px] text-text desk:text-body outline-brass-hi placeholder:text-faint data-[invalid]:shadow-[inset_0_0_0_1px_var(--color-err)] data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
      />
      {description !== undefined && (
        <Text slot="description" className="text-cap text-faint">
          {description}
        </Text>
      )}
      <FieldError className="text-cap text-err" />
    </AriaTextField>
  );
}
