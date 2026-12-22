import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import { FieldError, Text, TextArea, TextField } from 'react-aria-components';
import { FieldLabel, type FieldLabelSize } from './FieldLabel.tsx';

export interface TextAreaFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** A hint under the field, such as the format it expects. */
  description?: ReactNode;
  /** Shown while the field is empty, such as the value that applies then. */
  placeholder?: string;
  rows?: number;
  /**
   * What is wrong with the text, shown under the field as it is typed. It also keeps the form
   * around the field from being submitted, and a submit attempt moves focus here.
   */
  problem?: string | null;
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
  /** The label size: `small` sets it at the caption size instead of the heading size. */
  labelSize?: FieldLabelSize;
  isDisabled?: boolean;
  /** What the Enter key of a phone's keyboard says, when `onKeyDown` gives it a meaning. */
  enterKeyHint?: 'send';
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}

/** Several lines of text, for something technical: no spell check, a fixed-width face. */
export function TextAreaField({
  label,
  value,
  onChange,
  description,
  placeholder,
  rows = 3,
  problem = null,
  labelAside,
  labelSize,
  isDisabled = false,
  enterKeyHint,
  onKeyDown,
}: TextAreaFieldProps) {
  const area = useRef<HTMLTextAreaElement>(null);
  // The browser refuses to submit a form with a custom validity message, which also covers a save
  // that does not go through the form's own submit button.
  useEffect(() => area.current?.setCustomValidity(problem ?? ''), [problem]);
  return (
    <TextField
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      isInvalid={problem !== null}
      validationBehavior="aria"
      className="flex flex-col gap-1.5"
    >
      <FieldLabel aside={labelAside} {...(labelSize === undefined ? {} : { labelSize })}>
        {label}
      </FieldLabel>
      <TextArea
        ref={area}
        rows={rows}
        spellCheck={false}
        autoCapitalize="off"
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(enterKeyHint === undefined ? {} : { enterKeyHint })}
        {...(onKeyDown === undefined ? {} : { onKeyDown })}
        className="field mono min-h-11 resize-y px-3 py-2 text-label text-text desk:text-body outline-brass-hi placeholder:text-faint data-[disabled]:cursor-not-allowed data-[disabled]:opacity-60 data-[invalid]:border-err data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
      />
      {description !== undefined && (
        <Text slot="description" className="flex max-w-prose flex-col gap-0.5 text-meta text-muted">
          {description}
        </Text>
      )}
      <FieldError className="text-meta text-err">{problem}</FieldError>
    </TextField>
  );
}
