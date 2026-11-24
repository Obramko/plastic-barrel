import { Checkmark, ChevronDown } from '@carbon/icons-react';
import type { ReactNode } from 'react';
import {
  Select as AriaSelect,
  Button,
  type Key,
  ListBox,
  ListBoxItem,
  Popover,
  SelectValue,
  Text,
} from 'react-aria-components';
import { FieldLabel, type FieldLabelSize } from './FieldLabel.tsx';

export interface SelectOption {
  id: string;
  label: string;
}

export interface SelectProps {
  label: string;
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  autoFocus?: boolean;
  isRequired?: boolean;
  /** `inline` puts the label beside the field, `stacked` above it at the full width. */
  layout?: 'inline' | 'stacked';
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
  /** Lines under the field, read with it: what the choice means, where it comes from. */
  description?: ReactNode;
  /** Keeps the label for assistive technology only, where a row already names the choice. */
  labelHidden?: boolean;
  labelSize?: FieldLabelSize;
  /** Shown while nothing is chosen, such as "Choose a plate". */
  placeholder?: string;
}

/** A labelled single choice on React Aria, with the label beside the field or above it. */
export function Select({
  label,
  options,
  value,
  onChange,
  className = '',
  autoFocus = false,
  isRequired = false,
  layout = 'inline',
  labelAside,
  description,
  labelHidden = false,
  labelSize,
  placeholder,
}: SelectProps) {
  const fieldLabel = (
    <FieldLabel
      isRequired={isRequired}
      aside={labelAside}
      {...(labelSize === undefined ? {} : { labelSize })}
    >
      {label}
    </FieldLabel>
  );
  return (
    <AriaSelect
      autoFocus={autoFocus}
      isRequired={isRequired}
      selectedKey={value}
      {...(placeholder === undefined ? {} : { placeholder })}
      onSelectionChange={(key: Key | null) => {
        if (key !== null) onChange(String(key));
      }}
      className={`flex ${layout === 'inline' ? 'items-center gap-2' : 'flex-col items-stretch gap-1.5'} ${className}`}
    >
      {labelHidden ? <span className="sr-only">{fieldLabel}</span> : fieldLabel}
      <Button className="field inline-flex min-h-11 min-w-40 cursor-pointer items-center justify-between gap-3 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 desk:min-h-10">
        <SelectValue className="truncate" />
        <ChevronDown size={16} aria-hidden="true" className="text-muted" />
      </Button>
      {description !== undefined && (
        <Text slot="description" className="flex max-w-prose flex-col gap-0.5 text-meta text-muted">
          {description}
        </Text>
      )}
      <Popover className="surface min-w-(--trigger-width) overflow-auto p-1 shadow-surface">
        <ListBox className="outline-none">
          {options.map((option) => (
            <ListBoxItem
              key={option.id}
              id={option.id}
              textValue={option.label}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover data-[focused]:shadow-[inset_0_0_0_1px_var(--color-control-edge)] desk:min-h-9"
            >
              {({ isSelected }) => (
                <>
                  {option.label}
                  {isSelected && <Checkmark size={16} aria-hidden="true" className="text-muted" />}
                </>
              )}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
