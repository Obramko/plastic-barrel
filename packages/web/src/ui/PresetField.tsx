import { useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { SegmentedControl, type SegmentedOption } from './SegmentedControl.tsx';
import { TextField } from './TextField.tsx';

const CUSTOM = '__custom';
const EMPTY = '__empty';

export interface PresetFieldProps {
  label: string;
  /** The usual values, one segment each; the label may differ from the value, such as "Brass". */
  presets: readonly { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  /** The name of the free input that "Custom" opens, such as "Own nozzle variant". */
  customLabel: string;
  /** Adds a "None" segment for an empty value. */
  isOptional?: boolean;
  description?: string;
  maxLength?: number;
}

/**
 * A text value picked from a few usual ones with one press, or typed after choosing "Custom". A
 * value that is not one of the usual ones opens with "Custom" chosen.
 */
export function PresetField({
  label,
  presets,
  value,
  onChange,
  customLabel,
  isOptional = false,
  description,
  maxLength,
}: PresetFieldProps) {
  const { t } = useLingui();
  const isPreset = (text: string) =>
    (isOptional && text === '') || presets.some((preset) => preset.value === text);
  const [custom, setCustom] = useState(() => !isPreset(value));
  const chosen = custom ? CUSTOM : value === '' && isOptional ? EMPTY : value;
  const options: SegmentedOption<string>[] = [
    ...(isOptional ? [{ id: EMPTY, label: t`None` }] : []),
    ...presets.map((preset) => ({ id: preset.value, label: preset.label })),
    { id: CUSTOM, label: t`Custom` },
  ];
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label={label}
        layout="stacked"
        options={options}
        value={chosen}
        onChange={(id) => {
          setCustom(id === CUSTOM);
          if (id === EMPTY) onChange('');
          else if (id !== CUSTOM) onChange(id);
        }}
        {...(description === undefined ? {} : { description })}
      />
      {custom && (
        <TextField
          label={customLabel}
          value={value}
          onChange={onChange}
          {...(maxLength === undefined ? {} : { maxLength })}
        />
      )}
    </div>
  );
}
