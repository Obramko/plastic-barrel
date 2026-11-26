import { useLingui } from '@lingui/react/macro';
import { readClockTime } from '@plastic-barrel/core';
import { TextField, type TextFieldProps } from './TextField.tsx';

export interface ClockTimeFieldProps
  extends Omit<TextFieldProps, 'value' | 'onChange' | 'inputMode' | 'placeholder' | 'maxLength'> {
  value: string;
  onChange: (value: string) => void;
}

/**
 * A time of day typed on the 24-hour clock. A phone's number keys often have no colon, so the field
 * takes "18", "18.30", "18 30" or "1830" as well (`readClockTime`) and shows the time as "18:30" once
 * the person leaves it. With `validate` the caller adds its own rule, given the time read as
 * "HH:MM", or "" for an empty field.
 */
export function ClockTimeField({
  value,
  onChange,
  validate,
  onFocus,
  onBlur,
  ...props
}: ClockTimeFieldProps) {
  const { t } = useLingui();
  return (
    <TextField
      {...props}
      inputMode="numeric"
      placeholder="HH:MM"
      maxLength={5}
      value={value}
      onChange={onChange}
      validate={(text) => {
        if (text === '') return validate?.('') ?? null;
        const time = readClockTime(text);
        if (time === null) return t`Give the time as hours and minutes, such as 18 or 18.30.`;
        return validate?.(time) ?? null;
      }}
      onFocus={(event) => {
        // The keyboard comes up over the lower half of a phone; keep the field in sight above it.
        const field = event.target;
        setTimeout(() => field.scrollIntoView?.({ block: 'center', behavior: 'smooth' }), 300);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        const time = readClockTime(value);
        if (time !== null && time !== value) onChange(time);
        onBlur?.(event);
      }}
    />
  );
}
